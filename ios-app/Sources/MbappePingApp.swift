import SwiftUI
import UserNotifications

@main
struct MbappePingApp: App {
    @StateObject private var model = PingViewModel()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(model)
                .preferredColorScheme(.dark)
        }
    }
}
