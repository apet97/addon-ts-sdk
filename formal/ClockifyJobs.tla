---------------------------- MODULE ClockifyJobs ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Workers, Horizon, LeaseMs
VARIABLES now, service, generation, lease, promised, renewals, phase, revision, seen, running,
          row, marks, writes, safeWrite, safeMove, safeRepair
vars == <<now, service, generation, lease, promised, renewals, phase, revision, seen, running,
          row, marks, writes, safeWrite, safeMove, safeRepair>>

Empty == [owner |-> "none", until |-> 0, generation |-> 0]
NoPromises == [w \in Workers |-> 0]
Protected == {w \in Workers: now < promised[w]}
Observed(w) == seen[w].generation = generation
Live(w) == lease.owner = w /\ lease.until > now /\ lease.generation = generation /\ Observed(w)
Current(w) == Live(w) /\ running = w
Allowed(w) == Current(w) /\ service = "active"
Phase(w, stage) == phase' = [phase EXCEPT ![w] = stage]

Init == /\ now = 0 /\ generation = 1 /\ service = "active"
        /\ lease = Empty /\ promised = NoPromises /\ renewals = [w \in Workers |-> [state |-> "new", until |-> 0]]
        /\ phase = [w \in Workers |-> "new"]
        /\ revision = 0 /\ seen = [w \in Workers |-> [generation |-> 0, rev |-> 0]] /\ running = "none"
        /\ row = "new" /\ marks = 0 /\ writes = 0
        /\ safeWrite = TRUE /\ safeMove = TRUE /\ safeRepair = TRUE

Inspect(w) == /\ phase[w] = "new" /\ service = "active" /\ running = "none"
              /\ Phase(w, "ready") /\ seen' = [seen EXCEPT ![w] = [generation |-> generation, rev |-> revision]]
              /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision,
                             running, row, marks, writes, safeWrite, safeMove, safeRepair>>

Acquire(w) == /\ phase[w] = "ready" /\ service = "active" /\ running = "none"
              /\ (lease = Empty \/ lease.until <= now) /\ Observed(w)
              /\ Phase(w, "held")
              /\ lease' = [owner |-> w, until |-> now + LeaseMs, generation |-> generation]
              /\ promised' = [promised EXCEPT ![w] = now + LeaseMs]
              /\ UNCHANGED <<now, service, generation, renewals, revision, seen, running,
                             row, marks, writes, safeWrite, safeMove, safeRepair>>

ProposeRenewal(w) ==
    /\ Live(w) /\ renewals[w].state = "new"
    /\ renewals' = [renewals EXCEPT ![w] = [state |-> "pending", until |-> now + LeaseMs]]
    /\ UNCHANGED <<now, service, generation, lease, promised, phase, revision, seen, running,
                   row, marks, writes, safeWrite, safeMove, safeRepair>>

SettleRenewal(w) == renewals' = [renewals EXCEPT ![w] = [state |-> "done", until |-> 0]]

Renew(w) == /\ renewals[w].state = "pending" /\ Live(w) /\ now < renewals[w].until
            /\ SettleRenewal(w)
            /\ lease' = [lease EXCEPT !.until = renewals[w].until]
            /\ promised' = [promised EXCEPT ![w] = renewals[w].until]
            /\ UNCHANGED <<now, service, generation, phase, revision, seen, running,
                           row, marks, writes, safeWrite, safeMove, safeRepair>>

DiscardRenewal(w) ==
    /\ renewals[w].state = "pending" /\ ~Live(w)
    /\ SettleRenewal(w)
    /\ lease' = IF lease.owner = w /\ Observed(w) THEN Empty ELSE lease
    /\ UNCHANGED <<now, service, generation, promised, phase, revision, seen, running,
                   row, marks, writes, safeWrite, safeMove, safeRepair>>

Begin(w) == /\ phase[w] = "held" /\ service = "active" /\ Live(w)
            /\ running = "none" /\ seen[w].rev = revision /\ Observed(w)
            /\ safeMove' = (promised[w] > now /\ revision = seen[w].rev /\ Observed(w) /\ running = "none")
            /\ Phase(w, "running") /\ running' = w
            /\ revision' = revision + 1 /\ seen' = [seen EXCEPT ![w].rev = @ + 1]
            /\ UNCHANGED <<now, service, generation, lease, promised, renewals,
                           row, marks, writes, safeWrite, safeRepair>>

ClaimRow(w) ==
    /\ phase[w] = "running" /\ Allowed(w)
    /\ CASE row \in {"new", "unsent"} -> (row' = "unsent" /\ Phase(w, "claimed"))
         [] row \in {"sent", "uncertain"} -> (row' = "uncertain" /\ Phase(w, "readback"))
         [] OTHER -> (UNCHANGED row /\ Phase(w, "finish"))
    /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision, seen, running,
                   marks, writes, safeWrite, safeMove, safeRepair>>

MarkSent(w) == /\ phase[w] = "claimed" /\ row = "unsent" /\ Current(w)
               /\ row' = "sent" /\ marks' = marks + 1 /\ Phase(w, "dispatch")
               /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision, seen,
                              running, writes, safeWrite, safeMove, safeRepair>>

Dispatch(w) == /\ phase[w] = "dispatch" /\ Allowed(w)
               /\ safeWrite' = (service = "active" /\ running = w /\
                                Observed(w) /\ promised[w] > now /\ row = "sent" /\ writes = 0)
               /\ writes' = writes + 1 /\ Phase(w, "pending")
               /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision,
                              seen, running, row, marks, safeMove, safeRepair>>

\* The fence stops the write before it leaves. Its mark is taken back, unless another worker took the row over.
Withhold(w) == /\ phase[w] = "dispatch" /\ ~Allowed(w)
               /\ IF row = "sent" /\ Observed(w)
                  THEN row' = "unsent" /\ marks' = marks - 1
                  ELSE UNCHANGED <<row, marks>>
               /\ Phase(w, "cleanup")
               /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision, seen,
                              running, writes, safeWrite, safeMove, safeRepair>>

Resolve(w) == /\ phase[w] \in {"pending", "readback"} /\ Current(w)
              /\ row' \in IF phase[w] = "readback" THEN {"created", "uncertain"}
                                                    ELSE {"created", "refused", "uncertain"}
              /\ Phase(w, "finish")
              /\ UNCHANGED <<now, service, generation, lease, promised, renewals, revision,
                             seen, running, marks, writes, safeWrite, safeMove, safeRepair>>

Finish(w) == /\ phase[w] = "finish" /\ Current(w) /\ revision = seen[w].rev /\ Observed(w)
             /\ safeMove' = (running = w /\ promised[w] > now /\ revision = seen[w].rev /\ Observed(w))
             /\ running' = "none" /\ revision' = revision + 1 /\ Phase(w, "cleanup")
             /\ UNCHANGED <<now, service, generation, lease, promised, renewals, seen,
                            row, marks, writes, safeWrite, safeRepair>>

Release(w) == /\ phase[w] \in {"held", "cleanup"}
              /\ lease' = IF Live(w) THEN Empty ELSE lease
              /\ promised' = [promised EXCEPT ![w] = 0] /\ Phase(w, "done")
              /\ UNCHANGED <<now, service, generation, renewals, revision, seen, running,
                             row, marks, writes, safeWrite, safeMove, safeRepair>>

Repair == /\ running # "none" /\ lease.until <= now
          /\ safeRepair' = (promised[running] <= now)
          /\ running' = "none" /\ revision' = revision + 1
          /\ lease' = Empty /\ promised' = NoPromises
          /\ UNCHANGED <<now, service, generation, renewals, phase, seen, row, marks,
                         writes, safeWrite, safeMove>>

Drain == /\ service = "active" /\ service' \in {"inactive", "draining"}
         /\ UNCHANGED <<now, generation, lease, promised, renewals, phase, revision, seen,
                        running, row, marks, writes, safeWrite, safeMove, safeRepair>>

Interrupt == /\ service = "draining" /\ running # "none" /\ Live(running)
             /\ Phase(running, "cleanup") /\ running' = "none" /\ revision' = revision + 1
             /\ UNCHANGED <<now, service, generation, lease, promised, renewals, seen, row,
                            marks, writes, safeWrite, safeMove, safeRepair>>

Delete == /\ service # "deleted" /\ service' = "deleted"
          /\ lease' = Empty /\ promised' = NoPromises /\ running' = "none" /\ row' = "gone"
          /\ UNCHANGED <<now, generation, renewals, phase, revision, seen, marks, writes,
                         safeWrite, safeMove, safeRepair>>

Reinstall == /\ service = "deleted" /\ generation = 1
             /\ generation' = 2 /\ service' = "active" /\ revision' = 0
             /\ row' = "new" /\ marks' = 0 /\ writes' = 0
             /\ UNCHANGED <<now, lease, promised, renewals, phase, seen, running,
                            safeWrite, safeMove, safeRepair>>

Tick == /\ now < Horizon /\ now' = now + 1
        /\ UNCHANGED <<service, generation, lease, promised, renewals, phase, revision, seen,
                       running, row, marks, writes, safeWrite, safeMove, safeRepair>>

Next == Tick \/ Drain \/ Interrupt \/ Delete \/ Reinstall \/ Repair \/ \E w \in Workers:
          Inspect(w) \/ Acquire(w) \/ ProposeRenewal(w) \/ Renew(w) \/ DiscardRenewal(w)
          \/ Begin(w) \/ ClaimRow(w) \/ MarkSent(w)
          \/ Dispatch(w) \/ Withhold(w) \/ Resolve(w) \/ Finish(w) \/ Release(w)

LeaseExclusion == Cardinality(Protected) <= 1
JobOwnerPreserved == \A w \in Protected: lease.owner = w /\ lease.until = promised[w]
GenerationIsolation == /\ (lease # Empty => (lease.generation = generation /\ Observed(lease.owner)))
                       /\ (running # "none" => Observed(running))
DeadlineTakeover == \A w \in Workers:
    (phase[w] = "ready" /\ Observed(w) /\ service = "active" /\ running = "none" /\
     lease.until = now) => ENABLED Acquire(w)
DeadlineRepair == (running # "none" /\ lease.until = now) => ENABLED Repair
NoLapsedRenewal == \A w \in Workers: (lease.until <= now => ~(ENABLED Renew(w)))
JobRevisionCAS == safeMove
FencedWrites == safeWrite
NoRowReplay == writes <= marks /\ marks <= 1
StaleRepairOnly == safeRepair
DeletionCascades == service = "deleted" => (lease = Empty /\ running = "none" /\ row = "gone")
=============================================================================
