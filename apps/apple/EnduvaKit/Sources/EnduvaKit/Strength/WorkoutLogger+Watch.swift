import Foundation

/// The Apple Health side of a workout the Watch records: its `HKWorkoutSession` with the live builder (task 2.8b), in
/// a mirrored workout also the data channel to the iPhone (task 2.9).
@MainActor
public protocol WorkoutSessionRecorder: AnyObject {
    /// Whether a session runs, so a workout resumed after a relaunch without one isn't ended through it.
    var isRecording: Bool { get }
    /// The Enduva workout the running session records; nil while a session the iPhone started waits for `attach`.
    var workoutId: UUID? { get }
    /// Starts the session for the Enduva workout `workoutId`, mirrored to the iPhone when `mirrored`; throws when
    /// Health is unavailable or refused, or once the Enduva session of `ticket` (the one the start was requested in)
    /// has ended: checked when the HealthKit session is created, so a start that waited past a wipe never records into
    /// the next session.
    func start(workoutId: UUID, at date: Date, mirrored: Bool, ticket: SessionTicket) async throws
    /// Binds a session the iPhone started (`startWatchApp`) to its Enduva workout, tagging what it will save.
    func attach(workoutId: UUID) async throws
    /// Ends the session at `date` and saves the `HKWorkout` once, tagged with the Enduva workout id: `saved` with its
    /// UUID and the heart rate, `lost` when the save failed, nil when that is unknown (the save failed and Health
    /// couldn't be read to see whether it went through anyway; `settleOnWatch` asks again later).
    func end(at date: Date) async -> RecordedHealth?
    /// Ends the session without saving anything to Health (the workout was discarded).
    func discard()
    /// This app's own Watch recording of the Enduva workout in Health, e.g. a save that went through before a relaunch;
    /// throws when Health can't be read, which says nothing about a save.
    func ownSave(of workoutId: UUID) async throws -> UUID?
    /// Whether a session of this Watch recorded the Enduva workout (kept across relaunches): only that Watch may report
    /// the recording lost.
    func recorded(_ workoutId: UUID) -> Bool
    /// Hands the iPhone a message over the mirrored session's data channel; best effort, nothing while disconnected.
    func send(_ message: MirroredWorkoutMessage) async
    /// Takes back a session that outlived the app (a crash relaunch), once per launch; returns when that is done. Every
    /// settle waits for it, so no workout is reported lost while its session is still being recovered.
    func recover() async
}

extension WorkoutLogger {
    /// Starts a workout on the Watch and its workout session (Watch-only, or mirrored to the iPhone). The Enduva
    /// workout is written first and stays intact whatever happens to the session; a session that doesn't start is
    /// reported `lost`, the explicit signal that lets the iPhone save to Health instead. `ticket` is the session the
    /// start was requested in.
    @MainActor @discardableResult
    public func startOnWatch(
        title: String, routine: SyncItem<RoutineData>?, recording: WorkoutRecording = .watchOnly,
        recorder: any WorkoutSessionRecorder, ticket: SessionTicket = .unbound
    ) async throws -> UUID {
        let id = try await start(title: title, routine: routine, recording: recording)
        let startedAt = try await workout(id)?.workout.startedAt ?? now()
        do {
            try await recorder.start(
                workoutId: id, at: startedAt, mirrored: recording.mode == .mirrored, ticket: ticket)
        } catch {
            try await recordHealth(id, RecordedHealth(status: .lost))
        }
        return id
    }

    /// Ends a workout on the Watch: the end time is stored first (it is what the Health workout ends with), then the
    /// session's outcome (`settleOnWatch`).
    @MainActor
    public func finishOnWatch(
        _ id: UUID, recorder: any WorkoutSessionRecorder, ticket: SessionTicket = .unbound
    ) async throws {
        try await finish(id)
        // A mirroring iPhone learns of the finish before the session (and with it the data channel) ends.
        if recorder.isRecording, recorder.workoutId == id {
            let message = try await outgoingMessage()
            if ticket.isCurrent, recorder.workoutId == id { await recorder.send(message) }
        }
        try await settleOnWatch(recorder: recorder, ticket: ticket)
    }

    /// Hands the iPhone the workout changes it may not have yet, while a session records one. A wipe and relink while
    /// the message is read hands the recorder (and its data channel) to the next account, so it goes out only while the
    /// Enduva session of `ticket` is current and the recorder still records the workout it recorded before the read.
    @MainActor
    public func mirrorOnWatch(recorder: any WorkoutSessionRecorder, ticket: SessionTicket = .unbound) async {
        guard ticket.isCurrent, recorder.isRecording, let id = recorder.workoutId,
            let message = try? await outgoingMessage(), !message.changes.isEmpty,
            ticket.isCurrent, recorder.isRecording, recorder.workoutId == id
        else { return }
        await recorder.send(message)
    }

    /// Carries out the Watch's part of the save authority for every workout it saves (`HealthSaveAuthority`): a
    /// workout finished here or on the iPhone ends its session at the stored end time and saves; one without a session
    /// (power loss, a relaunch the session didn't survive) is reported `saved` if its save went through before, and
    /// `lost` otherwise, which lets the iPhone save it instead. Run after every change that can finish a workout: a
    /// finish here, adopted iPhone changes and a sync pull.
    ///
    /// It first waits for the launch's session recovery, so a session that survived a crash is ended and saved rather
    /// than reported lost. The recorder belongs to whichever Enduva session is current: once the session of `ticket`
    /// ended (a wipe, maybe followed by a new recording), this settle stops at its next step and never touches it.
    @MainActor
    public func settleOnWatch(recorder: any WorkoutSessionRecorder, ticket: SessionTicket = .unbound) async throws {
        await recorder.recover()
        // A workout discarded on either device takes its session along, without saving anything.
        // A session bound to a workout this Watch hasn't got yet (`receiveOnWatch`) keeps recording until a pull brings it.
        if recorder.isRecording, let id = recorder.workoutId {
            let gone = try await engine.rowState(WorkoutEntity.self, id: id) == .deleted
            if gone, ticket.isCurrent, recorder.workoutId == id { recorder.discard() }
        }
        for item in try await engine.items(WorkoutEntity.self) {
            guard ticket.isCurrent, try await settle(item, recorder: recorder, ticket: ticket) else { return }
        }
    }

    /// One workout's part of `settleOnWatch`; false once the session of `ticket` ended (the settle stops).
    @MainActor
    private func settle(
        _ item: SyncItem<WorkoutData>, recorder: any WorkoutSessionRecorder, ticket: SessionTicket
    ) async throws -> Bool {
        let recording = recorder.isRecording && recorder.workoutId == item.id
        switch HealthSaveAuthority.watchAction(for: item.payload, recording: recording) {
        case .none: return true
        case .endAndSave(let date):
            let health = await recorder.end(at: date)
            guard ticket.isCurrent else { return false }
            if let health { try await recordHealth(item.id, health) }
        case .reportLost:
            // Another Watch's recording isn't this one's to report, and an unreadable Health store leaves the
            // outcome unknown until the next settle.
            guard recorder.recorded(item.id) else { return true }
            let saved: UUID?
            do { saved = try await recorder.ownSave(of: item.id) } catch { return true }
            guard ticket.isCurrent else { return false }
            try await recordHealth(
                item.id,
                saved.map { RecordedHealth(status: .saved, workoutUUID: $0) } ?? RecordedHealth(status: .lost))
        }
        return true
    }

    /// Takes a message from the iPhone: adopts its changes and, for a session the iPhone started, binds the waiting
    /// session to the workout, or drops it when the workout is no longer the Watch's to record (reported lost or saved
    /// meanwhile). A workout the iPhone already finished is bound too: the settle ends it at the iPhone's end time.
    /// A message of another account (queued before a sign-out or relink), or one that arrives after the Enduva session
    /// of `ticket` ended, changes nothing.
    @MainActor
    public func receiveOnWatch(
        _ message: MirroredWorkoutMessage, recorder: any WorkoutSessionRecorder, ticket: SessionTicket = .unbound
    ) async throws {
        guard message.account == engine.account, ticket.isCurrent else { return }
        try await adopt(message)
        // A session that survived a crash may still be on its way back, unbound: the attach waits for it, so a queued
        // finish that is its first attach still binds it.
        await recorder.recover()
        guard ticket.isCurrent else { return }
        if let id = message.attachedWorkout, recorder.isRecording, recorder.workoutId == nil {
            let unknown = try await engine.rowState(WorkoutEntity.self, id: id) == .absent
            let workout = try await workout(id)?.workout
            guard ticket.isCurrent else { return }
            // A workout this Watch hasn't got: the iPhone pushed its create before the attach got here, so the message
            // no longer carries it. Its recording is still the Watch's: bound, and saved once a sync pull brings it.
            if unknown
                || workout.map({ $0.healthkitSaveOwner == .watch && $0.healthkitStatus == .recording }) == true
            {
                try await recorder.attach(workoutId: id)
            } else {
                recorder.discard()
            }
        }
        try await settleOnWatch(recorder: recorder, ticket: ticket)
    }
}
