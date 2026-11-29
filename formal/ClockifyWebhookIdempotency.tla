-------------------- MODULE ClockifyWebhookIdempotency --------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Workers, Horizon, LeaseMs, CompletedTtl
VARIABLES now, row, phase, acquired, protectedUntil, claim
vars == <<now, row, phase, acquired, protectedUntil, claim>>

\* Source map: addon-sdk/src/clockify/clockify-webhook-idempotency.ts (post-500e45c working tree).
\* One key, distinct immutable owners, one invocation per worker. Deadlines
\* and phases below are separate from the two specification-only witnesses:
\* acquired records successful claim times; protectedUntil records retention.
Empty == [kind |-> "empty", owner |-> "none", until |-> 0]
Live == row.kind # "empty" /\ now < row.until
Owns(w) == Live /\ row.kind = "active" /\ row.owner = w
Working == {"work", "complete", "release"}
Entitled == {w \in Workers: phase[w] \in Working /\ now < acquired[w] + LeaseMs}
ExpectedClaim == IF now < protectedUntil THEN "completed"
                 ELSE IF Entitled # {} THEN "in_progress" ELSE "acquired"
Observe(result) == claim' = [returned |-> result, expected |-> ExpectedClaim]
Init == /\ now = 0 /\ row = Empty
        /\ claim = [returned |-> "none", expected |-> "none"]
        /\ phase = [w \in Workers |-> "new"]
        /\ acquired = [w \in Workers |-> 0] /\ protectedUntil = 0

\* claimState prunes and inspects the row in the same synchronous call.
ClaimState(w) ==
    /\ phase[w] = "new"
    /\ IF Live THEN
           LET result == IF row.kind = "done" THEN "completed" ELSE "in_progress"
           IN /\ Observe(result)
              /\ phase' = [phase EXCEPT ![w] = result]
              /\ UNCHANGED <<row, acquired>>
       ELSE /\ Observe("acquired")
            /\ row' = [kind |-> "active", owner |-> w, until |-> now + LeaseMs]
            /\ phase' = [phase EXCEPT ![w] = "work"]
            /\ acquired' = [acquired EXCEPT ![w] = now]
    /\ UNCHANGED <<now, protectedUntil>>

\* Awaited work can remain pending across other workers' actions and ticks.
Finish(w, dest) == /\ phase[w] = "work" /\ phase' = [phase EXCEPT ![w] = dest]
                   /\ UNCHANGED <<now, row, acquired, protectedUntil, claim>>
FinishOk(w) == Finish(w, "complete")
Finish5xx(w) == Finish(w, "release")
\* A throw and a 5xx have identical lease effects; only the caller result differs.
FinishThrow(w) == Finish(w, "release")

\* complete: only a current owner records a completion.
Complete(w) == /\ phase[w] = "complete" /\ Owns(w)
               /\ row' = [kind |-> "done", owner |-> w, until |-> now + CompletedTtl]
               /\ protectedUntil' = now + CompletedTtl
               /\ phase' = [phase EXCEPT ![w] = "ok"]
               /\ UNCHANGED <<now, acquired, claim>>

\* complete and pruneExpired: observe expiry or loss on attempted completion;
\* drop an expired row, preserve a successor, then enter the cleanup branch.
Pruned == IF Live THEN row ELSE Empty
Timeout(w) == /\ phase[w] = "complete" /\ ~Owns(w)
              /\ row' = Pruned /\ phase' = [phase EXCEPT ![w] = "release"]
              /\ UNCHANGED <<now, acquired, protectedUntil, claim>>

\* release: release never changes another live owner's row.
Release(w) == /\ phase[w] = "release"
              /\ row' = IF Owns(w) THEN Empty ELSE Pruned
              /\ phase' = [phase EXCEPT ![w] = "finished"]
              /\ UNCHANGED <<now, acquired, protectedUntil, claim>>

\* Injected clock: external clock advances independently between store calls.
Tick == /\ now < Horizon /\ now' = now + 1
        /\ UNCHANGED <<row, phase, acquired, protectedUntil, claim>>
Next == Tick \/ \E w \in Workers:
        ClaimState(w) \/ FinishOk(w) \/ Finish5xx(w)
        \/ FinishThrow(w) \/ Complete(w) \/ Timeout(w) \/ Release(w)

\* Independent observers of what each successful acquisition was promised.
ClaimResult == claim.returned = claim.expected
UniqueOwner == Cardinality(Entitled) <= 1
LiveOwnerPreserved == \A w \in Entitled: Owns(w)
CompletionRetained == now < protectedUntil => (Live /\ row.kind = "done")
\* Every published completion belongs to a worker that reported success.
CompletionOwner == row.kind = "done" => phase[row.owner] = "ok"
=============================================================================
