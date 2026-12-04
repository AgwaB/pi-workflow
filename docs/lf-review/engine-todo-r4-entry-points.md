# R4: existing campaign shard command boundaries

Policy: an existing Goal ID belonging to a campaign advances under the campaign runner only. Ordinary commands do not get a standalone override. Refusals point to `/workflow goal campaign resume <id>` or `/workflow goal campaign continue <id>`; those commands still enforce the campaign's own control and admission rules.

| Ordinary entry point | Boundary |
| --- | --- |
| `/workflow goal resume`, `/workflow resume` | `resumeRun` resolves the exact ID and refuses before permissions, cleanup, reset or dispatch. An arbitrary reset callback does not confer campaign authority. |
| `workflow_goal_control` action `continue` (warm or cold) | Veto before choosing the warm/cold path or showing its confirmation; each path independently reaches the engine veto. |
| `/workflow goal recover` | Veto during claim and planning, at the claim's publication check, and at the engine launch boundary for a recovery plan. No fresh admission is offered for a shard. |
| `/workflow goal judge`, `workflow_goal_control` action `judge` | Veto during capture and submission for existing/legacy shards. The campaign has no judgment action. A new shard with a human criterion cannot pass per-shard consent. |
| `/workflow goal profile <run-id>` (profile exception) | Campaign admission binds the profile. Veto at capture and submission rather than let an ordinary command change the admission for pending work. |
| `/workflow wait` on a live shard | The generic foreground wait drives the scheduler, so it is refused for existing active shards. Status/feedback reads and campaign observation do not start a foreground scheduler. |

The startup `resumeSupervisors` scan excludes all Goal runs rather than re-admitting them. Read-only status/list/criteria/evidence/log commands and pause/stop do not open new model work. Ordinary new-run/draft/routing commands admit a distinct new Goal; they do not resume or recover an existing run ID. Campaign start/restart/continuation use the per-run consent gate; in-place campaign resume uses the module-private reset callback bound to the exact ID and project, under the publication lease.

The membership veto does not change the journal or ledger format. New per-run consent records can name the exact ID before the runner publishes it. Older records are identified by an exact journal ID, or, for the unpublished-ID interval, by a matching captured launch digest and shard claim plus consent. Committed continuation/fork lineage resolves to a successor if its ledger actually carries that ID; a successor's future attempt is not treated as the old Goal. The command text artifact itself is not opened by the veto.
