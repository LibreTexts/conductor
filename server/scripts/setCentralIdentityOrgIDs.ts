/**
 * setCentralIdentityOrgIDs.ts
 *
 * Sets Organization.centralIdentityOrgID from a CSV with header columns
 * `orgID` and `centralIdentityOrgID`. Idempotent: rerunning re-sets the same values.
 *
 * Usage (from server/):
 *   npx tsx scripts/setCentralIdentityOrgIDs.ts path/to/orgs.csv
 */

import "dotenv/config";
import fs from "fs";
import mongoose from "mongoose";
import { parse } from "csv-parse/sync";
import logger from "../logger.js";
import Organization from "../models/organization.js";

async function run() {
  if (!process.env.MONGOOSEURI) {
    throw new Error("MONGOOSEURI environment variable is not set.");
  }
  const csvPath = process.argv[2];
  if (!csvPath) throw new Error("Usage: tsx scripts/setCentralIdentityOrgIDs.ts <file.csv>");

  const rows: { orgID: string; centralIdentityOrgID: string }[] = parse(
    fs.readFileSync(csvPath),
    { columns: true, skip_empty_lines: true, trim: true, bom: true },
  );

  await mongoose.connect(process.env.MONGOOSEURI);
  try {
    for (const { orgID, centralIdentityOrgID } of rows) {
      const id = Number(centralIdentityOrgID);
      if (!orgID || !Number.isInteger(id)) {
        logger.warn({ orgID, centralIdentityOrgID }, "Skipping invalid row");
        continue;
      }
      const res = await Organization.updateOne(
        { orgID },
        { $set: { centralIdentityOrgID: id } },
      );
      if (res.matchedCount === 0) {
        logger.warn({ orgID }, "No organization found");
      } else {
        logger.info({ orgID, centralIdentityOrgID: id }, "Updated organization");
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

//run()
//  .then(() => process.exit(0))
//  .catch((err) => {
//    logger.error({ err }, "setCentralIdentityOrgIDs failed");
//    process.exit(1);
//  });
