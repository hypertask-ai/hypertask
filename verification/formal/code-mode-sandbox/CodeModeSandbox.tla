-------------------------- MODULE CodeModeSandbox --------------------------
EXTENDS Naturals, Sequences, TLC

CONSTANTS CallerCatalog, CodeModeTools, OutsideTools, MaxCalls, MaxSubmits,
          CatalogExcludesCode, RejectCodeNames, DeadlineGuard

ASSUME /\ CallerCatalog # {}
       /\ CallerCatalog \cap (CodeModeTools \cup OutsideTools) = {}
       /\ MaxCalls \in Nat
       /\ MaxSubmits \in Nat
       /\ MaxSubmits > MaxCalls

Names == CallerCatalog \cup CodeModeTools \cup OutsideTools

Lookup == IF CatalogExcludesCode THEN CallerCatalog ELSE CallerCatalog \cup CodeModeTools

VARIABLES active, expired, calls, queue, inflight, dispatched

vars == <<active, expired, calls, queue, inflight, dispatched>>

Init == /\ active = TRUE
        /\ expired = FALSE
        /\ calls = 0
        /\ queue = <<>>
        /\ inflight = FALSE
        /\ dispatched = <<>>

Submit(t) == /\ active
             /\ calls < MaxSubmits
             /\ IF DeadlineGuard /\ expired
                  THEN UNCHANGED <<calls, queue>>
                  ELSE /\ calls' = calls + 1
                       /\ queue' = IF calls + 1 > MaxCalls THEN queue ELSE Append(queue, t)
             /\ UNCHANGED <<active, expired, inflight, dispatched>>

closed == ~active \/ expired

Drop == /\ queue # <<>>
        /\ ~inflight
        /\ DeadlineGuard
        /\ closed
        /\ queue' = Tail(queue)
        /\ UNCHANGED <<active, expired, calls, inflight, dispatched>>

Refuse == /\ queue # <<>>
          /\ ~inflight
          /\ ~(DeadlineGuard /\ closed)
          /\ \/ RejectCodeNames /\ Head(queue) \in CodeModeTools
             \/ Head(queue) \notin Lookup
          /\ queue' = Tail(queue)
          /\ UNCHANGED <<active, expired, calls, inflight, dispatched>>

Dispatch == /\ queue # <<>>
            /\ ~inflight
            /\ ~(DeadlineGuard /\ closed)
            /\ ~(RejectCodeNames /\ Head(queue) \in CodeModeTools)
            /\ Head(queue) \in Lookup
            /\ dispatched' = Append(dispatched, [tool |-> Head(queue), late |-> closed])
            /\ queue' = Tail(queue)
            /\ inflight' = TRUE
            /\ UNCHANGED <<active, expired, calls>>

Complete == /\ inflight
            /\ inflight' = FALSE
            /\ UNCHANGED <<active, expired, calls, queue, dispatched>>

DeadlinePasses == /\ ~expired
                  /\ expired' = TRUE
                  /\ UNCHANGED <<active, calls, queue, inflight, dispatched>>

TearDown == /\ active
            /\ active' = FALSE
            /\ UNCHANGED <<expired, calls, queue, inflight, dispatched>>

Finished == /\ ~active
            /\ queue = <<>>
            /\ ~inflight
            /\ UNCHANGED vars

Next == \/ \E t \in Names : Submit(t)
        \/ Drop \/ Refuse \/ Dispatch \/ Complete
        \/ DeadlinePasses \/ TearDown \/ Finished

Spec == Init /\ [][Next]_vars

NoRecursiveCodeMode == \A i \in 1..Len(dispatched) : dispatched[i].tool \notin CodeModeTools

CallsWithinCap == Len(dispatched) <= MaxCalls

CallerScopeOnly == \A i \in 1..Len(dispatched) : dispatched[i].tool \in CallerCatalog

NoPostDeadlineDispatch == \A i \in 1..Len(dispatched) : ~dispatched[i].late

=============================================================================
