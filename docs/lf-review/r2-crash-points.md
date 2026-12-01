# LF r2: interrupted writes

Admission linearizes at the claim journal link, not at the claim-file link. The table journal is read again on every append retry. Claims admitted before a veto may finish; no later claim may pass it. Each partition owner holds its campaign mutation lease through settlement/replay. Siblings only acknowledge an already-durable, matching settlement.

| Last write / next failing write | Recovery and accounting | Regression |
| --- | --- | --- |
| Drift detected, stop journal link fails | Do not write the stopped ledger. Retry the veto before the local stop. | `R2-STOP: drift stop link fails` |
| Drift veto linked, ledger rename fails | Siblings stop without reopening the owner; owner replays the journaled transition against its original ledger digest. | `R2-STOP: drift ledger rename fails` |
| Drift ledger committed | The journal veto is already present; no annotation is needed. | `R2-STOP: drift after stopped ledger` |
| Settlement fence / quota slot, staging not yet linked | Siblings wait. The owner may observe again because no terminal transition was sealed. A reservation for the same run is reused. | `C3-01: … interrupted after slot` |
| Staging linked, ledger rename fails | Owner replays the exact ledger transition without a replacement observation, then writes one terminal fact. Resume still verifies unrelated historical runs. | `R2-FENCE`; `R2-RECOVER: replay does not waive …` |
| Settlement ledger durable, terminal absent | Owner continue, a completed sibling's step, or resume can acknowledge the terminal without a new start. | `R2-RECOVER`; `C3-01: … interrupted after ledger` |
| Terminal written, annotation absent | Terminal UNKNOWN itself is the stop fact; no second stop or charge. This covers K exhaustion and exhausted restart allowance. | `STOP-01`; `LF-C3` |
| Admission CAS loses, denial not yet linked | A fresh owner closes the exact non-admitted generation via the journal CAS; old-format and already-admitted starting records stay ambiguous. | `R2-DENY: … before denial`; `crash after an admitted start` |
| Denial linked, claim still present / claim removed, pending rename fails | Verify the shard, attempt and generation never got a claim (or require an explicit pre-confirmation release for an admitted claim), unlink only the matching generation, and restore pending. The same attempt can subsequently be admitted once. | `R2-DENY: … after denial`; `… after unlink` |
| Amendment or release linked, publication intent absent | Retry against the winning amendment/release; don't re-consume a slot or append a second amendment. | `R2-LA-PUBLISH: retry at amendment/intent`; KP/KB retry cases |
| Publication intent durable, successor consent / ledger absent | Reservation blocks a competing creator. Matching partial consent is reused and the child cannot start until commit. | `R2-LA-PUBLISH: retry at child consent/child ledger`; KP/KB ledger cases |
| Child files durable, source marker or source ledger missing | Same intent completes retirement. Child remains inert. | `R2-LA-PUBLISH: retry at source marker/source ledger` |
| LD re-bound journal entries partly published | Publication fence blocks budget admission; retry dedupes rebound facts and commits. | `R2-LA-PUBLISH: LD re-bound before commit` |
| Commit absent / present but caller interrupted | Reuse the matching intent to commit or return the existing successor. Never initialize an advanced ledger again. CLI recovery doesn't start work; the successor needs resume consent. | `R2-LA-PUBLISH: retry at commit/after commit` |

Policy: budget/stop-line is a fresh check against journal cost plus in-flight bounds, not a permanent table-wide stop (in-flight bounds can later clear). Pause, explicit worker cancel without a stopping run, and declined resume consent do not stop siblings. A partition tamper verdict during a step is recorded before the ledger. A verified damaged journal already blocks admission, but no local verdict is written without a durable veto. Journal I/O errors abort the step and remain retryable. A verification-only tamper verdict remains local (legacy KD behavior). Decline or a launch failure after possible admission follows the existing UNKNOWN rule unless there is the explicit no-confirmation release.

Compatibility: existing claim/journal readers do not require the new fields. An old single-worker KP release with no settlement fences or publication intent is tested and stays released through fork. The r1 body-only staging format can acknowledge an already matching ledger and accepts a retry producing the same body. It did not contain enough information to reconstruct a different pre-ledger observation; no arbitrary transition is invented for it.

## r3: additional I/O and recovery boundaries

| Last write / next failing write | Recovery and accounting | Regression |
| --- | --- | --- |
| Journal entry read fails at admission or claim CAS | No start, claim entry or final ledger verdict. A linked-but-unadmitted claim file is cleaned up by generation recovery; a sibling can start once the journal is readable. | `R3-STOP-IO: entry EIO at admission/claim CAS` |
| Genuine trusted-ledger mismatch / journal read fails before table veto | No local tamper verdict. A later attempt must durably link the veto before writing the ledger; if that rename fails, siblings still see the stop. | `R3-STOP-IO: entry EIO at table veto` |
| Verified journal chain mismatch | All workers refuse admission. No local-only stop remains if the journal is restored. | `R3-STOP-IO: verified hash corruption` |
| Claim and running ledger durable / running journal link fails | On actual extension resume, a live observation creates no fence or terminal and leaves the claim bound intact. Re-observe only the same ID; the offline achieved outcome settles once. | `R3-LIVE-OBSERVE` |
| Cancel recorded / fence linked / no staging file (ENOSPC) | Re-observe the admitted attempt before finalizing cancel. Siblings wait until the original fence is acknowledged. A known terminal settles once; a stopping terminal is the table veto even if cancel was requested. | `R3-CANCEL-FENCE: staging ENOSPC …` |
| Held run's in-place resume is refused / fence only / cancel | Re-observe without an in-place resume or fresh start. If the Goal record is still held, acknowledge the fence with that status and keep its existing bound. | `R3-CANCEL-FENCE: cancelled held run …` |
| KP release A durable / intent A fails / sibling releases B | Resolve the source's uncarried run by ID/index and the owner's release `stopSeq`. Reuse the recorded release and cost, not the newest table stop. | `R3-KP-RETRY-TARGET` |
| LD publication pending / commit link fails | Sibling runner waits and names the source worker's `continue` command, not a backoff time. Retry on the source commits once. | `R2-LA-PUBLISH: LD re-bound before commit` (r3 notification assertion) |

These are filesystem failure-injection and deterministic race tests in local fixtures, not a physical power-loss test or validation of operational records/ACLs.
