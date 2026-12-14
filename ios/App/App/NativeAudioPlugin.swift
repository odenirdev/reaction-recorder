import AVFoundation
import Capacitor

/// Records the mic natively, outside WebKit's voice processing ("call mode").
///
/// Session per route (docs/superpowers/specs/2026-12-13-ios-native-audio-design.md):
/// - headphones / Bluetooth: `.videoRecording`, no voice processing → full-band voice;
/// - speaker: voice processing on, so the mic does not re-record the video from the speaker.
/// The input is the built-in bottom mic, the one iPhones use for calls, unless the user
/// picks a wired/USB headset mic (never the call-quality Bluetooth HFP mic).
///
/// The mic is written losslessly (the tap's own PCM, CAF); encoding happens once, at compose.
@objc(NativeAudioPlugin)
public class NativeAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NativeAudioPlugin"
    public let jsName = "NativeAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startMic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopMic", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "diagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "compose", returnType: CAPPluginReturnPromise),
    ]

    private enum Route: String { case headphones, bluetooth, speaker }

    /// One recording. Only touched on `queue`.
    private final class Take {
        let engine: AVAudioEngine
        let url: URL
        var file: AVAudioFile?
        var framesWritten: AVAudioFramePosition = 0
        var startedAtMs: Double?
        var pendingStart: CAPPluginCall?

        init(engine: AVAudioEngine, file: AVAudioFile) {
            self.engine = engine
            self.file = file
            self.url = file.url
        }
    }

    private static let firstBufferTimeout: TimeInterval = 2
    private static let levelInterval: TimeInterval = 1.0 / 15

    private let session = AVAudioSession.sharedInstance()
    private let queue = DispatchQueue(label: "native-audio")
    private var route: Route = .speaker
    private var take: Take?
    private var useHeadsetMic = false

    override public func load() {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(routeChanged(_:)),
                           name: AVAudioSession.routeChangeNotification, object: session)
        center.addObserver(self, selector: #selector(interrupted(_:)),
                           name: AVAudioSession.interruptionNotification, object: session)
        center.addObserver(self, selector: #selector(mediaServicesReset(_:)),
                           name: AVAudioSession.mediaServicesWereResetNotification, object: session)
    }

    // MARK: - JS API

    @objc func prepare(_ call: CAPPluginCall) {
        queue.async {
            do {
                self.route = try self.configureSession()
                call.resolve([
                    "route": self.route.rawValue,
                    "headsetMic": self.headsetPort() != nil,
                    "session": self.snapshot(),
                ])
            } catch {
                call.reject("prepare failed: \(error.localizedDescription)")
            }
        }
    }

    @objc func setMic(_ call: CAPPluginCall) {
        queue.async {
            self.useHeadsetMic = call.getBool("headset") ?? false
            do {
                try self.selectMic()
                call.resolve(self.snapshot())
            } catch {
                call.reject("setMic failed: \(error.localizedDescription)")
            }
        }
    }

    /// Resolves once the first mic buffer arrives, with the epoch time of its first sample.
    @objc func startMic(_ call: CAPPluginCall) {
        queue.async {
            guard self.take == nil else { return call.reject("already recording") }
            do {
                let take = try self.makeTake()
                take.pendingStart = call
                self.take = take
                try take.engine.start()
            } catch {
                self.teardown(discard: true)
                return call.reject("startMic failed: \(error.localizedDescription)")
            }
            self.queue.asyncAfter(deadline: .now() + Self.firstBufferTimeout) {
                guard let pending = self.take?.pendingStart, pending === call else { return }
                self.teardown(discard: true)
                pending.reject("startMic failed: no audio from the mic")
            }
        }
    }

    @objc func stopMic(_ call: CAPPluginCall) {
        queue.async {
            guard let take = self.take, let startedAtMs = take.startedAtMs else {
                return call.reject("not recording")
            }
            take.engine.inputNode.removeTap(onBus: 0)
            take.engine.stop()
            // Runs after the buffers the tap already queued, so the tail is not lost.
            self.queue.async {
                let sampleRate = take.file?.processingFormat.sampleRate ?? 48_000
                take.file = nil // closes the file before JS reads it
                self.take = nil
                call.resolve([
                    "path": take.url.path,
                    "startedAtMs": startedAtMs,
                    "durationMs": Double(take.framesWritten) / sampleRate * 1000,
                ])
            }
        }
    }

    @objc func diagnostics(_ call: CAPPluginCall) {
        queue.async { call.resolve(self.snapshot()) }
    }

    /// Final mp4: the web recording's frames + native mic (shifted by `micOffsetSec`) +
    /// the source video's own audio from `sourceStartSec`, each with its volume.
    @objc func compose(_ call: CAPPluginCall) {
        guard let videoPath = call.getString("videoPath"), let micPath = call.getString("micPath") else {
            return call.reject("compose: videoPath and micPath are required")
        }
        let input = ComposeInput(
            video: Self.fileURL(videoPath),
            mic: Self.fileURL(micPath),
            micOffsetSec: call.getDouble("micOffsetSec") ?? 0,
            source: call.getString("sourcePath").map(Self.fileURL),
            sourceStartSec: call.getDouble("sourceStartSec") ?? 0,
            micVolume: Float(call.getDouble("micVolume") ?? 1),
            sourceVolume: Float(call.getDouble("sourceVolume") ?? 0.6)
        )
        DispatchQueue.global(qos: .userInitiated).async {
            let export: AVAssetExportSession
            do {
                export = try Self.makeExport(input)
            } catch {
                return call.reject("compose failed: \(error.localizedDescription)")
            }
            export.exportAsynchronously {
                guard export.status == .completed, let url = export.outputURL else {
                    let why = export.error?.localizedDescription ?? "export status \(export.status.rawValue)"
                    return call.reject("compose failed: \(why)")
                }
                call.resolve(["path": url.path, "uri": url.absoluteString])
            }
        }
    }

    // MARK: - Compose

    private struct ComposeInput {
        let video: URL
        let mic: URL
        let micOffsetSec: Double
        let source: URL?
        let sourceStartSec: Double
        let micVolume: Float
        let sourceVolume: Float
    }

    /// Accepts both `file://` URIs (Filesystem plugin) and plain paths (this plugin).
    private static func fileURL(_ value: String) -> URL {
        if let url = URL(string: value), url.isFileURL { return url }
        return URL(fileURLWithPath: value)
    }

    private static func composeError(_ message: String) -> NSError {
        NSError(domain: "NativeAudio", code: 2, userInfo: [NSLocalizedDescriptionKey: message])
    }

    private static func makeExport(_ input: ComposeInput) throws -> AVAssetExportSession {
        let composition = AVMutableComposition()
        let videoAsset = AVURLAsset(url: input.video)
        guard let videoTrack = videoAsset.tracks(withMediaType: .video).first,
              let compVideo = composition.addMutableTrack(withMediaType: .video,
                                                          preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw composeError("the recording has no video track")
        }
        let duration = videoAsset.duration
        try compVideo.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: videoTrack, at: .zero)
        compVideo.preferredTransform = videoTrack.preferredTransform

        var mix: [AVMutableAudioMixInputParameters] = []
        // Mic: a positive offset means it started after the video; a negative one trims its head.
        let offset = CMTime(seconds: input.micOffsetSec, preferredTimescale: 48_000)
        let micParams = try addAudio(from: input.mic, to: composition, videoDuration: duration,
                                     trim: offset < .zero ? CMTimeMultiply(offset, multiplier: -1) : .zero,
                                     at: offset > .zero ? offset : .zero, volume: input.micVolume)
        guard let micParams else { throw composeError("the mic file has no audio") }
        mix.append(micParams)
        // Source audio comes from the file itself, never re-recorded through the air.
        if let source = input.source,
           let params = try addAudio(from: source, to: composition, videoDuration: duration,
                                     trim: CMTime(seconds: input.sourceStartSec, preferredTimescale: 48_000),
                                     at: .zero, volume: input.sourceVolume) {
            mix.append(params)
        }

        guard let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetHighestQuality) else {
            throw composeError("cannot create the export session")
        }
        let audioMix = AVMutableAudioMix()
        audioMix.inputParameters = mix
        export.audioMix = audioMix
        export.outputFileType = .mp4
        export.outputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("reaction-\(UUID().uuidString).mp4")
        return export
    }

    /// Inserts `[trim, trim + length)` of the file's audio at `at`, clipped to the video's end.
    /// Returns nil when the file has no audio or nothing of it falls inside the video.
    private static func addAudio(from url: URL, to composition: AVMutableComposition, videoDuration: CMTime,
                                 trim: CMTime, at: CMTime, volume: Float) throws -> AVMutableAudioMixInputParameters? {
        let asset = AVURLAsset(url: url)
        guard let track = asset.tracks(withMediaType: .audio).first else { return nil }
        let length = CMTimeMinimum(asset.duration - trim, videoDuration - at)
        guard length > .zero,
              let compTrack = composition.addMutableTrack(withMediaType: .audio,
                                                          preferredTrackID: kCMPersistentTrackID_Invalid) else {
            return nil
        }
        try compTrack.insertTimeRange(CMTimeRange(start: trim, duration: length), of: track, at: at)
        let params = AVMutableAudioMixInputParameters(track: compTrack)
        params.setVolume(volume, at: .zero)
        return params
    }

    // MARK: - Session

    private func configureSession() throws -> Route {
        // A2DP only, never `.allowBluetooth` (HFP): AirPods play in high quality and
        // the input stays on the built-in mic.
        // `.mixWithOthers`: WebKit plays the <video> in its own process with its own,
        // non-mixable session; without this, starting playback interrupts our take.
        try session.setCategory(.playAndRecord, mode: .videoRecording,
                                options: [.allowBluetoothA2DP, .mixWithOthers])
        try session.setPreferredSampleRate(48_000)
        try session.setActive(true)
        let route = Self.detectRoute(session.currentRoute)
        if route == .speaker {
            try session.setCategory(.playAndRecord, mode: .default,
                                    options: [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers])
        }
        // An unplugged headset forgets the choice, so plugging one in asks again.
        if headsetPort() == nil { useHeadsetMic = false }
        try selectMic()
        return route
    }

    private func headsetPort() -> AVAudioSessionPortDescription? {
        session.availableInputs?.first { $0.portType == .headsetMic || $0.portType == .usbAudio }
    }

    private func selectMic() throws {
        if useHeadsetMic, let headset = headsetPort() {
            try session.setPreferredInput(headset)
        } else {
            try selectBottomMic()
        }
    }

    /// Choosing only the built-in port lets the mode pick the mic (`.videoRecording`
    /// picks one near the camera, at the top of the device).
    private func selectBottomMic() throws {
        guard let builtIn = session.availableInputs?.first(where: { $0.portType == .builtInMic }) else { return }
        try session.setPreferredInput(builtIn)
        if let bottom = builtIn.dataSources?.first(where: { $0.orientation == .bottom }) {
            try builtIn.setPreferredDataSource(bottom)
        }
    }

    private static func detectRoute(_ route: AVAudioSessionRouteDescription) -> Route {
        for output in route.outputs {
            switch output.portType {
            case .headphones, .usbAudio, .lineOut: return .headphones
            case .bluetoothA2DP, .bluetoothLE, .bluetoothHFP: return .bluetooth
            default: continue
            }
        }
        return .speaker
    }

    // MARK: - Recording

    private func makeTake() throws -> Take {
        let engine = AVAudioEngine()
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(route == .speaker)
        // Again here: opening the camera or enabling voice processing can move the input.
        try selectMic()
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            throw NSError(domain: "NativeAudio", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "no mic input available"])
        }
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("mic-\(UUID().uuidString).caf")
        let file = try AVAudioFile(forWriting: url, settings: format.settings,
                                   commonFormat: format.commonFormat, interleaved: format.isInterleaved)
        let take = Take(engine: engine, file: file)
        var lastLevelAt: TimeInterval = 0 // only touched on the tap thread
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, time in
            let now = AVAudioTime.seconds(forHostTime: time.hostTime)
            var level: Float?
            if now - lastLevelAt >= Self.levelInterval {
                lastLevelAt = now
                level = Self.rms(of: buffer)
            }
            self?.queue.async {
                if let level { self?.notifyListeners("level", data: ["rms": level]) }
                self?.write(buffer, at: time, into: take)
            }
        }
        engine.prepare()
        return take
    }

    /// Linear RMS of the first channel, for the voice meter.
    private static func rms(of buffer: AVAudioPCMBuffer) -> Float? {
        guard let samples = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
        var sum: Float = 0
        for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
        return (sum / Float(buffer.frameLength)).squareRoot()
    }

    private func write(_ buffer: AVAudioPCMBuffer, at time: AVAudioTime, into take: Take) {
        guard take === self.take, let file = take.file else { return }
        do {
            try file.write(from: buffer)
        } catch {
            return
        }
        take.framesWritten += AVAudioFramePosition(buffer.frameLength)
        if take.startedAtMs == nil {
            let startedAtMs = Self.epochMs(of: time)
            take.startedAtMs = startedAtMs
            take.pendingStart?.resolve(["startedAtMs": startedAtMs])
            take.pendingStart = nil
        }
    }

    /// Wall-clock time (epoch ms) of a buffer's first sample, from its host time, so the
    /// tap's delivery latency (~one buffer) does not shift the sync.
    private static func epochMs(of time: AVAudioTime) -> Double {
        let nowMs = Date().timeIntervalSince1970 * 1000
        guard time.isHostTimeValid else { return nowMs }
        let ageSeconds = AVAudioTime.seconds(forHostTime: mach_absolute_time())
            - AVAudioTime.seconds(forHostTime: time.hostTime)
        return nowMs - ageSeconds * 1000
    }

    private func teardown(discard: Bool) {
        guard let take else { return }
        take.engine.inputNode.removeTap(onBus: 0)
        take.engine.stop()
        take.file = nil
        take.pendingStart = nil
        self.take = nil
        if discard { try? FileManager.default.removeItem(at: take.url) }
    }

    // MARK: - Notifications

    @objc private func routeChanged(_ note: Notification) {
        let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
        let reason = AVAudioSession.RouteChangeReason(rawValue: raw).map(Self.name) ?? "unknown"
        queue.async {
            self.notifyListeners("sessionChange", data: ["reason": reason, "session": self.snapshot()])
        }
    }

    /// Spec: an interrupted take (call, Siri) is discarded.
    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        // Who interrupted us is the gate's question; iOS only hints at it.
        var reason = "interruption"
        if #available(iOS 14.5, *),
           let why = note.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt {
            reason += " (iOS reason \(why): \(Self.interruptionReasonName(why)))"
        }
        queue.async { self.discardTake(reason: reason) }
    }

    private static func interruptionReasonName(_ raw: UInt) -> String {
        switch raw {
        case 0: return "another session became active"
        case 1: return "app was suspended"
        case 2: return "built-in mic muted"
        case 3: return "route disconnected"
        default: return "unknown"
        }
    }

    @objc private func mediaServicesReset(_ note: Notification) {
        queue.async { self.discardTake(reason: "mediaServicesReset") }
    }

    private func discardTake(reason: String) {
        let wasRecording = take != nil
        take?.pendingStart?.reject("startMic failed: \(reason)")
        teardown(discard: true)
        notifyListeners("interruption", data: ["reason": reason, "wasRecording": wasRecording])
    }

    // MARK: - Diagnostics

    /// What the gate checks: WebKit must not change category/mode/input while we record.
    private func snapshot() -> [String: Any] {
        let current = session.currentRoute
        var data: [String: Any] = [
            "category": session.category.rawValue,
            "mode": session.mode.rawValue,
            "options": Int(session.categoryOptions.rawValue),
            "inputs": current.inputs.map { $0.portType.rawValue },
            "outputs": current.outputs.map { $0.portType.rawValue },
            "sampleRate": session.sampleRate,
            "recording": take != nil,
            "voiceProcessing": take?.engine.inputNode.isVoiceProcessingEnabled ?? false,
        ]
        if let source = session.inputDataSource {
            data["inputDataSource"] = source.dataSourceName
            if let orientation = source.orientation { data["inputOrientation"] = orientation.rawValue }
        }
        if let format = take?.file?.processingFormat {
            data["fileFormat"] = "\(format.sampleRate) Hz, \(format.channelCount) ch"
        }
        return data
    }

    private static func name(_ reason: AVAudioSession.RouteChangeReason) -> String {
        switch reason {
        case .newDeviceAvailable: return "newDeviceAvailable"
        case .oldDeviceUnavailable: return "oldDeviceUnavailable"
        case .categoryChange: return "categoryChange"
        case .override: return "override"
        case .wakeFromSleep: return "wakeFromSleep"
        case .noSuitableRouteForCategory: return "noSuitableRouteForCategory"
        case .routeConfigurationChange: return "routeConfigurationChange"
        default: return "unknown"
        }
    }
}
