-------------------------- MODULE CodeModeSandbox --------------------------
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS CallerCatalog, CodeModeTools, OutsideTools, MaxCalls, MaxSubmits,
          CatalogExcludesCode, RejectCodeNames, DeadlineGuard,
          WriteActions, ScriptModes, MaxScripts, JournalExits, Guards

MaxParallelReads == 4
MaxScriptsPerCaller == 2
Callers == {"owner", "other"}
ExitPaths == {"result", "error", "timeout"}

ASSUME /\ CallerCatalog # {}
       /\ CallerCatalog \cap (CodeModeTools \cup OutsideTools) = {}
       /\ MaxCalls \in Nat
       /\ MaxSubmits \in Nat
       /\ MaxSubmits > MaxCalls
       /\ WriteActions \subseteq CallerCatalog
       /\ ScriptModes \subseteq {"execute", "query"}
       /\ JournalExits \subseteq ExitPaths
       /\ Guards \subseteq {"readOnly", "concurrency", "callerCap"}

Names == CallerCatalog \cup CodeModeTools \cup OutsideTools

Lookup == IF CatalogExcludesCode THEN CallerCatalog ELSE CallerCatalog \cup CodeModeTools

VARIABLES mode, active, expired, calls, queue, dispatched, journal, returned, running, slots

vars == <<mode, active, expired, calls, queue, dispatched, journal, returned, running, slots>>

Init == /\ mode \in ScriptModes
        /\ active = TRUE
        /\ expired = FALSE
        /\ calls = 0
        /\ queue = <<>>
        /\ dispatched = <<>>
        /\ journal = <<>>
        /\ returned = <<>>
        /\ running = [c \in Callers |-> IF c = "owner" THEN 1 ELSE 0]
        /\ slots = running

closed == ~active \/ expired

InFlight == {i \in 1..Len(dispatched) : dispatched[i].outcome = "in_flight"}

SlotLimit == IF "concurrency" \notin Guards THEN MaxCalls
             ELSE IF mode = "query" THEN MaxParallelReads ELSE 1

SlotFree == Cardinality(InFlight) < SlotLimit

Permitted(t) == /\ ~(RejectCodeNames /\ t \in CodeModeTools)
                /\ t \in Lookup
                /\ ~("readOnly" \in Guards /\ mode = "query" /\ t \in WriteActions)

Enqueue(t, late) == /\ calls < MaxSubmits
                    /\ calls' = calls + 1
                    /\ queue' = IF calls + 1 > MaxCalls THEN queue
                                ELSE Append(queue, [tool |-> t, arrivedLate |-> late])
                    /\ UNCHANGED <<mode, active, expired, dispatched, journal, returned, running, slots>>

Submit(t) == /\ ~closed
             /\ Enqueue(t, FALSE)

LateArrive(t) == /\ closed
                 /\ Enqueue(t, TRUE)

Drop == /\ queue # <<>>
        /\ SlotFree
        /\ DeadlineGuard
        /\ closed
        /\ queue' = Tail(queue)
        /\ UNCHANGED <<mode, active, expired, calls, dispatched, journal, returned, running, slots>>

Refuse == /\ queue # <<>>
          /\ SlotFree
          /\ ~(DeadlineGuard /\ closed)
          /\ ~Permitted(Head(queue).tool)
          /\ queue' = Tail(queue)
          /\ UNCHANGED <<mode, active, expired, calls, dispatched, journal, returned, running, slots>>

Dispatch == /\ queue # <<>>
            /\ SlotFree
            /\ ~(DeadlineGuard /\ closed)
            /\ Permitted(Head(queue).tool)
            /\ dispatched' = Append(dispatched, [tool |-> Head(queue).tool, late |-> closed,
                                                arrivedLate |-> Head(queue).arrivedLate,
                                                outcome |-> "in_flight"])
            /\ journal' = Append(journal, [tool |-> Head(queue).tool, outcome |-> "in_flight"])
            /\ queue' = Tail(queue)
            /\ UNCHANGED <<mode, active, expired, calls, returned, running, slots>>

Complete == /\ \E i \in InFlight, o \in {"ok", "failed"} :
                 /\ dispatched' = [dispatched EXCEPT ![i].outcome = o]
                 /\ journal' = [journal EXCEPT ![i].outcome = o]
            /\ UNCHANGED <<mode, active, expired, calls, queue, returned, running, slots>>

DeadlinePasses == /\ ~expired
                  /\ expired' = TRUE
                  /\ UNCHANGED <<mode, active, calls, queue, dispatched, journal, returned, running, slots>>

TearDown == /\ active
            /\ active' = FALSE
            /\ \E path \in ExitPaths :
                 /\ path = "timeout" => expired
                 /\ path = "result" => queue = <<>> /\ InFlight = {}
                 /\ returned' = IF path \in JournalExits THEN journal ELSE <<>>
            /\ running' = [running EXCEPT !["owner"] = @ - 1]
            /\ slots' = [slots EXCEPT !["owner"] = @ - 1]
            /\ UNCHANGED <<mode, expired, calls, queue, dispatched, journal>>

RunningTotal == Cardinality(UNION {{c} \X (1..running[c]) : c \in Callers})

CanAdmit(c) == /\ RunningTotal < MaxScripts
               /\ "callerCap" \in Guards => slots[c] < MaxScriptsPerCaller

Admit(c) == /\ CanAdmit(c)
            /\ running' = [running EXCEPT ![c] = @ + 1]
            /\ slots' = [slots EXCEPT ![c] = @ + 1]
            /\ UNCHANGED <<mode, active, expired, calls, queue, dispatched, journal, returned>>

Release(c) == /\ running[c] > IF c = "owner" /\ active THEN 1 ELSE 0
              /\ running' = [running EXCEPT ![c] = @ - 1]
              /\ slots' = [slots EXCEPT ![c] = @ - 1]
              /\ UNCHANGED <<mode, active, expired, calls, queue, dispatched, journal, returned>>

Crash(c) == /\ running[c] > IF c = "owner" /\ active THEN 1 ELSE 0
            /\ running' = [running EXCEPT ![c] = @ - 1]
            /\ UNCHANGED <<mode, active, expired, calls, queue, dispatched, journal, returned, slots>>

SlotExpires(c) == /\ slots[c] > running[c]
                  /\ slots' = [slots EXCEPT ![c] = @ - 1]
                  /\ UNCHANGED <<mode, active, expired, calls, queue, dispatched, journal, returned, running>>

Finished == /\ ~active
            /\ queue = <<>>
            /\ InFlight = {}
            /\ UNCHANGED vars

Next == \/ \E t \in Names : Submit(t)
        \/ \E t \in Names : LateArrive(t)
        \/ Drop \/ Refuse \/ Dispatch \/ Complete
        \/ DeadlinePasses \/ TearDown
        \/ \E c \in Callers : Admit(c)
        \/ \E c \in Callers : Release(c)
        \/ \E c \in Callers : Crash(c)
        \/ \E c \in Callers : SlotExpires(c)
        \/ Finished

Spec == Init /\ [][Next]_vars

NoRecursiveCodeMode == \A i \in 1..Len(dispatched) : dispatched[i].tool \notin CodeModeTools

CallsWithinCap == Len(dispatched) <= MaxCalls

CallerScopeOnly == \A i \in 1..Len(dispatched) : dispatched[i].tool \in CallerCatalog

NoPostDeadlineDispatch == \A i \in 1..Len(dispatched) : ~dispatched[i].late

LateCallDrop == \A i \in 1..Len(dispatched) : ~dispatched[i].arrivedLate

ReadOnlyScope == mode = "query" => \A i \in 1..Len(dispatched) : dispatched[i].tool \notin WriteActions

ParallelReadBound == mode = "query" => Cardinality(InFlight) <= MaxParallelReads

SerializedWrites == mode = "execute" => Cardinality(InFlight) <= 1

JournalComplete == ~active => /\ Len(returned) = Len(dispatched)
                              /\ \A i \in 1..Len(returned) :
                                   /\ returned[i].tool = dispatched[i].tool
                                   /\ returned[i].outcome \in {"in_flight", dispatched[i].outcome}

PerCallerConcurrencyBound == \A c \in Callers : running[c] <= MaxScriptsPerCaller

OtherCallerNotStarved == \A c \in Callers : slots[c] = 0 => CanAdmit(c)

SlotsCoverRunning == \A c \in Callers : running[c] <= slots[c]

=============================================================================
