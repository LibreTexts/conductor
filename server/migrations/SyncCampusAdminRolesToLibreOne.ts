import logger from "../logger.js";
import mongoose from "mongoose";
import Organization from "../models/organization.js";
import User from "../models/user.js";
import CentralIdentityService from "../api/services/central-identity-service.js";
import { matchLibreOneOrg, LibreOneOrgCandidate } from "../util/libreOneOrgMatch.js";
//import dotenv from "dotenv";
//dotenv.config();

/**
 * Pushes existing Conductor campus admin roles to LibreOne as `org_admin` on
 * the user's `user_organization` row, so other apps on the LibreOne IdP see them.
 *
 * Phase A links each Conductor org to its LibreOne org (`centralIdentityOrgID`)
 * by exact name/alias match. Orgs with no single match are logged; set their
 * `centralIdentityOrgID` by hand in Mongo and rerun.
 * Phase B sets `org_admin` in LibreOne for every campusadmin role on a linked org.
 *
 * Idempotent: LibreOne find-or-creates the membership and overwrites admin_role.
 * Pass `--dry-run` to log intended writes without making them.
 */

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function runMigration() {
  const dryRun = process.argv.includes("--dry-run");
  try {
    if (!process.env.MONGOOSEURI) {
      throw new Error("MONGOOSEURI environment variable is not set.");
    }
    const libreOne = new CentralIdentityService();
    if (!libreOne.isConfigured()) {
      throw new Error("CENTRAL_IDENTITY_URL/USER/KEY environment variables are not set.");
    }

    await mongoose.connect(process.env.MONGOOSEURI, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    } as mongoose.ConnectOptions);
    logger.info({ dryRun }, "Connected to MongoDB.");

    // Phase A: link Conductor orgs to LibreOne orgs.
    const orgs = await Organization.find(
      { orgID: { $ne: "libretexts" } },
      { orgID: 1, name: 1, shortName: 1, abbreviation: 1, aliases: 1, centralIdentityOrgID: 1 }
    ).lean();
    const linked = new Map<string, number>();
    let newlyLinked = 0;
    let unmatched = 0;

    for (const org of orgs) {
      if (org.centralIdentityOrgID) {
        linked.set(org.orgID, org.centralIdentityOrgID);
        continue;
      }
      try {
        const res = await libreOne.getOrgs({ query: org.name, limit: 50 });
        const candidates: LibreOneOrgCandidate[] = res.data?.data ?? [];
        const match = matchLibreOneOrg(org, candidates);
        if (!match) {
          unmatched += 1;
          logger.warn(
            { orgID: org.orgID, name: org.name, candidates: candidates.map((c) => ({ id: c.id, name: c.name })) },
            "No single LibreOne org match; set centralIdentityOrgID by hand"
          );
          continue;
        }
        logger.info({ orgID: org.orgID, libreOneOrgID: match.id, libreOneName: match.name }, "Linking org");
        if (!dryRun) {
          await Organization.updateOne({ orgID: org.orgID }, { $set: { centralIdentityOrgID: match.id } });
        }
        linked.set(org.orgID, match.id);
        newlyLinked += 1;
      } catch (err) {
        unmatched += 1;
        logger.warn({ err, orgID: org.orgID }, "LibreOne org lookup failed");
      }
      await sleep(250);
    }

    // Phase B: push campus admin roles.
    const users = await User.find(
      { roles: { $elemMatch: { role: "campusadmin", org: { $ne: "libretexts" } } } },
      { _id: 0, uuid: 1, centralID: 1, roles: 1 }
    ).lean();
    let pushed = 0;
    let skipped = 0;
    let failed = 0;

    for (const user of users) {
      for (const role of user.roles ?? []) {
        if (role.role !== "campusadmin" || !role.org || role.org === "libretexts") continue;
        const libreOneOrgID = linked.get(role.org);
        if (!user.centralID || !libreOneOrgID) {
          skipped += 1;
          logger.warn(
            { uuid: user.uuid, orgID: role.org, hasCentralID: !!user.centralID, orgLinked: !!libreOneOrgID },
            "Skipping campus admin role"
          );
          continue;
        }
        if (dryRun) {
          logger.info({ uuid: user.uuid, centralID: user.centralID, libreOneOrgID }, "Would set org_admin");
          pushed += 1;
          continue;
        }
        try {
          await libreOne.updateUserAdminRole(user.centralID, libreOneOrgID, "org_admin");
          pushed += 1;
        } catch (err) {
          failed += 1;
          logger.warn({ err, uuid: user.uuid, orgID: role.org }, "Failed to set org_admin in LibreOne");
        }
        await sleep(250);
      }
    }

    logger.info(
      { dryRun, orgsLinked: newlyLinked, orgsUnmatched: unmatched, rolesPushed: pushed, rolesSkipped: skipped, rolesFailed: failed },
      "Campus admin role sync to LibreOne complete"
    );
  } catch (err) {
    logger.error({ err }, "Error during migration");
    throw err;
  } finally {
    await mongoose.disconnect();
  }
}

// Uncomment to run standalone (from server/): npx tsx migrations/SyncCampusAdminRolesToLibreOne.ts [--dry-run]
//runMigration()
//   .then(() => process.exit(0))
//   .catch(() => process.exit(1));
