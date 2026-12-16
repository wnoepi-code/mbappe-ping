import SwiftUI
import UIKit
import AudioToolbox
import UserNotifications

@MainActor
final class PingViewModel: ObservableObject {
    static let ntfyBase = "https://ntfy.sh"
    static let ntfyPrefix = "mbappe-ping-v1-"

    @Published var name: String = UserDefaults.standard.string(forKey: "mbappe_name") ?? ""
    @Published var room: String = UserDefaults.standard.string(forKey: "mbappe_room") ?? ""
    @Published var serverUrl: String = UserDefaults.standard.string(forKey: "mbappe_server") ?? ""
    @Published var statusText: String = "Not connected"
    @Published var isOnline: Bool = false
    @Published var feedback: String = ""
    @Published var showPopup: Bool = false
    @Published var popupSender: String = "Your Friend"

    let deviceId: String
    private var listenTask: Task<Void, Never>?

    init() {
        if let saved = UserDefaults.standard.string(forKey: "mbappe_device_id"), !saved.isEmpty {
            self.deviceId = saved
        } else {
            let created = "ios-\(UUID().uuidString.prefix(8).lowercased())"
            UserDefaults.standard.set(created, forKey: "mbappe_device_id")
            self.deviceId = created
        }
        requestNotifications()
        if !room.isEmpty {
            connect()
        }
    }

    static func normalizeRoom(_ raw: String) -> String {
        let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let allowed = lower.map { ch -> Character in
            (ch.isASCII && (ch.isLetter || ch.isNumber || ch == "-" || ch == "_")) ? ch : "-"
        }
        let collapsed = String(allowed)
            .replacingOccurrences(of: "-+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        return String(collapsed.prefix(64))
    }

    func requestNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
    }

    func saveAndConnect() {
        room = Self.normalizeRoom(room)
        serverUrl = serverUrl.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        UserDefaults.standard.set(name, forKey: "mbappe_name")
        UserDefaults.standard.set(room, forKey: "mbappe_room")
        UserDefaults.standard.set(serverUrl, forKey: "mbappe_server")
        connect()
    }

    func connect() {
        listenTask?.cancel()
        let cleanRoom = Self.normalizeRoom(room)
        guard !cleanRoom.isEmpty else {
            isOnline = false
            statusText = "Not paired"
            return
        }

        statusText = "Connecting..."
        isOnline = false

        listenTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                do {
                    try await self.streamLoop(room: cleanRoom)
                } catch {
                    if Task.isCancelled { break }
                    self.isOnline = false
                    self.statusText = "Reconnecting..."
                    try? await Task.sleep(nanoseconds: 2_500_000_000)
                }
            }
        }
    }

    private func streamLoop(room: String) async throws {
        let useCustom = !serverUrl.isEmpty
        let urlString: String
        if useCustom {
            let encRoom = room.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? room
            let encId = deviceId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? deviceId
            let encName = (name.isEmpty ? "iPhone" : name).addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "iPhone"
            urlString = "\(serverUrl)/api/events?room=\(encRoom)&deviceId=\(encId)&name=\(encName)"
        } else {
            let topic = "\(Self.ntfyPrefix)\(room)"
            urlString = "\(Self.ntfyBase)/\(topic)/sse"
        }

        guard let url = URL(string: urlString) else { return }
        var req = URLRequest(url: url)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 3600

        let (bytes, response) = try await URLSession.shared.bytes(for: req)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }

        self.isOnline = true
        self.statusText = useCustom ? "Live (Server)" : "Live (ntfy.sh)"

        var currentEvent = "message"
        for try await line in bytes.lines {
            if Task.isCancelled { break }
            if line.hasPrefix("event:") {
                currentEvent = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                let dataStr = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                handleEvent(useCustom: useCustom, eventName: currentEvent, dataStr: dataStr)
            }
        }
    }

    private func handleEvent(useCustom: Bool, eventName: String, dataStr: String) {
        guard let data = dataStr.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }

        if useCustom {
            guard eventName == "ping" else { return }
            if (json["senderId"] as? String) == deviceId { return }
            let sender = (json["senderName"] as? String)?.isEmpty == false ? (json["senderName"] as! String) : "Your Friend"
            triggerPopup(from: sender)
        } else {
            guard (json["event"] as? String) == "message",
                  let msg = json["message"] as? String,
                  !msg.isEmpty else { return }
            if let innerData = msg.data(using: .utf8),
               let inner = try? JSONSerialization.jsonObject(with: innerData) as? [String: Any] {
                if (inner["senderId"] as? String) == deviceId { return }
                let sender = (inner["senderName"] as? String)?.isEmpty == false ? (inner["senderName"] as! String) : "Your Friend"
                triggerPopup(from: sender)
            } else {
                let sender = (json["title"] as? String) ?? "Your Friend"
                triggerPopup(from: sender)
            }
        }
    }

    func triggerPopup(from sender: String) {
        popupSender = sender
        showPopup = true
        AudioServicesPlaySystemSound(1007)
        let gen = UINotificationFeedbackGenerator()
        gen.notificationOccurred(.warning)
    }

    func sendPing() async {
        let cleanRoom = Self.normalizeRoom(room)
        guard !cleanRoom.isEmpty else {
            feedback = "Enter a Shared Room Code first."
            return
        }
        let senderName = name.isEmpty ? "iPhone Friend" : name
        feedback = "Sending Mbappé..."

        do {
            if !serverUrl.isEmpty {
                guard let url = URL(string: "\(serverUrl)/api/ping") else { return }
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                let body: [String: Any] = ["room": cleanRoom, "senderId": deviceId, "senderName": senderName]
                req.httpBody = try JSONSerialization.data(withJSONObject: body)
                let (_, res) = try await URLSession.shared.data(for: req)
                guard let http = res as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    feedback = "Server error"
                    return
                }
                feedback = "Sent to friend!"
            } else {
                let topic = "\(Self.ntfyPrefix)\(cleanRoom)"
                guard let url = URL(string: "\(Self.ntfyBase)/\(topic)") else { return }
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("\(senderName) sent Mbappé!", forHTTPHeaderField: "Title")
                req.setValue("urgent", forHTTPHeaderField: "Priority")
                req.setValue("soccer,rotating_light", forHTTPHeaderField: "Tags")
                let body: [String: Any] = [
                    "type": "mbappe_ping",
                    "senderId": deviceId,
                    "senderName": senderName,
                    "ts": Int(Date().timeIntervalSince1970 * 1000)
                ]
                req.httpBody = try JSONSerialization.data(withJSONObject: body)
                let (_, res) = try await URLSession.shared.data(for: req)
                guard let http = res as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    feedback = "Relay error"
                    return
                }
                feedback = "Sent! Your friend's phone is popping up now."
            }
        } catch {
            feedback = "Network error: \(error.localizedDescription)"
        }
    }
}

struct ContentView: View {
    @EnvironmentObject var model: PingViewModel

    private func loadMbappeImage() -> UIImage? {
        if let path = Bundle.main.path(forResource: "mbappe", ofType: "jpg") {
            return UIImage(contentsOfFile: path)
        }
        return nil
    }

    var body: some View {
        ZStack {
            Color(red: 0.04, green: 0.05, blue: 0.08).ignoresSafeArea()

            ScrollView {
                VStack(spacing: 18) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Mbappé Ping")
                                .font(.title2.bold())
                                .foregroundColor(.white)
                            Text("Instant phone-to-phone popup")
                                .font(.caption)
                                .foregroundColor(.gray)
                        }
                        Spacer()
                        HStack(spacing: 6) {
                            Circle()
                                .fill(model.isOnline ? Color.green : Color.orange)
                                .frame(width: 8, height: 8)
                            Text(model.statusText)
                                .font(.caption.bold())
                                .foregroundColor(.white)
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.white.opacity(0.08))
                        .clipShape(Capsule())
                    }

                    // Main trigger card
                    VStack(spacing: 16) {
                        Button {
                            Task { await model.sendPing() }
                        } label: {
                            VStack(spacing: 10) {
                                if let uiImg = loadMbappeImage() {
                                    Image(uiImage: uiImg)
                                        .resizable()
                                        .scaledToFill()
                                        .frame(width: 104, height: 70)
                                        .clipShape(RoundedRectangle(cornerRadius: 12))
                                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.white.opacity(0.8), lineWidth: 2))
                                }
                                Text("SEND TO FRIEND")
                                    .font(.headline.weight(.black))
                                    .foregroundColor(.white)
                                Text("Tap to pop up image")
                                    .font(.caption)
                                    .foregroundColor(.white.opacity(0.85))
                            }
                            .frame(width: 220, height: 220)
                            .background(
                                RadialGradient(
                                    colors: [Color.red, Color(red: 0.55, green: 0.08, blue: 0.08)],
                                    center: .topLeading,
                                    startRadius: 10,
                                    endRadius: 210
                                )
                            )
                            .clipShape(Circle())
                            .shadow(color: .red.opacity(0.4), radius: 22, y: 10)
                        }

                        if !model.feedback.isEmpty {
                            Text(model.feedback)
                                .font(.footnote.weight(.semibold))
                                .foregroundColor(.blue)
                                .multilineTextAlignment(.center)
                        }

                        Button("Test Popup Here") {
                            model.triggerPopup(from: "Test Preview")
                        }
                        .font(.subheadline.bold())
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Color.white.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    .padding(20)
                    .background(Color.white.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 22))

                    // Pairing settings
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Pair With Your Friend")
                            .font(.headline)
                            .foregroundColor(.white)

                        TextField("Your Name (e.g. Ahmet)", text: $model.name)
                            .textFieldStyle(.plain)
                            .padding(12)
                            .background(Color.white.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 10))

                        TextField("Shared Room Code (e.g. balikesir-ankara-99)", text: $model.room)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .textFieldStyle(.plain)
                            .padding(12)
                            .background(Color.white.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 10))

                        TextField("Server URL (leave blank for free ntfy.sh)", text: $model.serverUrl)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .textFieldStyle(.plain)
                            .padding(12)
                            .background(Color.white.opacity(0.08))
                            .clipShape(RoundedRectangle(cornerRadius: 10))

                        Button("Save & Connect") {
                            model.saveAndConnect()
                        }
                        .font(.headline)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .background(Color.blue)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    .padding(18)
                    .background(Color.white.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 22))
                }
                .padding(18)
            }

            // 100% Full-Screen Closable Mbappé Popup
            if model.showPopup {
                ZStack {
                    Color.black.ignoresSafeArea()
                    VStack(spacing: 14) {
                        HStack {
                            Text("\(model.popupSender) sent Mbappé!")
                                .font(.headline)
                                .foregroundColor(.white)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                                .background(Color.white.opacity(0.15))
                                .clipShape(Capsule())
                            Spacer()
                            Button {
                                model.showPopup = false
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.title3.bold())
                                    .foregroundColor(.white)
                                    .frame(width: 48, height: 48)
                                    .background(Color.red)
                                    .clipShape(Circle())
                            }
                        }

                        Spacer()

                        if let uiImg = loadMbappeImage() {
                            Image(uiImage: uiImg)
                                .resizable()
                                .scaledToFit()
                                .clipShape(RoundedRectangle(cornerRadius: 14))
                        }

                        Spacer()

                        Button("Close") {
                            model.showPopup = false
                        }
                        .font(.headline.bold())
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(Color.white.opacity(0.18))
                        .clipShape(RoundedRectangle(cornerRadius: 14))
                    }
                    .padding(18)
                }
                .transition(.scale.combined(with: .opacity))
                .zIndex(999)
            }
        }
        .animation(.spring(response: 0.25, dampingFraction: 0.8), value: model.showPopup)
    }
}
