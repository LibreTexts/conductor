# Testing PR #1056 (cxone-fixes)

Use a dev CXOne library and a test project for every remixer step. Watch the server logs the whole time.

## 0. Before you start

- Check out `cxone-fixes`. Run `npm ci` in `server/` and `client/`.
- Run the automated checks:
  - `server/`: `npm test` (expect 105 pass) and `npm run build`
  - `client/`: `npm test` (expect 327 pass) and `npm run build`
- Signal tests need real POSIX signals. Windows does not deliver SIGTERM to `tsx watch` the way ECS does. Run steps 2 and 3 in a Linux container or WSL using the built server:

  ```sh
  cd server && npm run build && node dist/server.js
  ```

- Keep a Mongo shell open on the dev database. Remixer jobs live in the `prejectremixerjobs` collection (the misspelling is the real name).

~~## 1. Speed and correctness of a publish~~

1. Build a remix with 50 or more pages. Mix new pages, imported pages (some with attachments), moves and renames. Include pages at least three levels deep.
2. Publish. Note how long the job takes. For a baseline, publish the same remix from `master` on a second project.
3. When the job finishes, check the live book against the draft:
   - Sibling order matches in every chapter.
   - Titles and renames are correct, and no pages are duplicated.
   - Imported pages have their attachments, and images in the page body load.
   - Pages show the right article type (topic or guide). Back Matter comes last.
4. Look for `breaker open` in the logs. One or two trips is fine. Repeated trips mean the new gate limits (12 in flight, 50ms apart) go past the WAF limit. Turn them down with `CXONE_GATE_MAX_IN_FLIGHT` and `CXONE_GATE_MIN_INTERVAL_MS`, no deploy needed.

## 2. Graceful restart during a publish (SIGTERM)

1. Start a large publish.
2. Partway through, send SIGTERM: `kill -TERM <pid>`, or `docker stop -t 120 <container>`.
3. In the logs, expect:
   - `Conductor is shutting down...`
   - `Waiting for background jobs to finish` with `activeJobs >= 1`
   - If the job runs longer than 90s: `Background jobs still running; asking them to stop`
   - `Conductor shutdown successfully.` and exit code 0 in under 110s
4. The job document should have `status: "error"` and the message "Publishing was interrupted by a server restart...".
5. Restart the server and open the project. Pages the run created show up in the draft, in draft order.
6. Publish again. It finishes with no duplicate pages, and the order matches the draft.

## 3. Crash during a publish (SIGKILL) and the dead-job reaper

1. Start a large publish, then `kill -9 <pid>`.
2. Restart the server. The job stays `running`.
3. Skip the 20 minute wait by backdating the job:

   ```js
   db.prejectremixerjobs.updateOne(
     { jobID: "<jobID>" },
     { $set: { updatedAt: new Date(Date.now() - 21 * 60_000) } }
   )
   ```

4. Reload the project page so the client polls job status. Expect:
   - The log line `Reaped remixer job that died with its server`
   - Job `status: "error"`, the draft restored, and created pages shown in draft order
5. Publish again. It is accepted and finishes cleanly.
6. Repeat steps 1 to 3, but click Save on the draft instead of reloading. The save also reaps the job and goes through.

Negative check: on a healthy long publish, look at `updatedAt` in Mongo. It should move forward about every 60s (the heartbeat). A healthy job must never get reaped.

~~## 4. Job status endpoint~~

- Call `GET /api/v1/remixer/<bad-id>/publish` while signed in. Expect a 404 project error, not a 500, and no `getRemixerJobStatus unexpected error` in the logs.
- Call it as a user who is not a member of the project. Expect an unauthorized error.

## 5. Other bulk jobs still finish across a restart

- Start a Restacker bulk license job, then send SIGTERM within a few seconds. The drain waits for it. The job ends either finished or with its failure status written, and never stuck at running.
- Run a metadata editor or authorship bulk update once with normal traffic. It should run at least as fast as on `master`.

## 6. Before production

- Set ECS `stopTimeout` to 120 on the task definition. This must ship first. The code drains for up to 110s, and the default 30s timeout SIGKILLs it partway.
- After deploy, check CloudWatch for `breaker open` and `Background jobs did not stop in time` over the first few days.
