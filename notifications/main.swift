import Cocoa
import UserNotifications

let center = UNUserNotificationCenter.current()
let app = NSApplication.shared

struct Plan: Codable {
    let id: String
    let agent: String
    let due: Int64
    let body: String
    let active: Bool
}

struct Batch: Codable {
    let home: String
    let plans: [Plan]
}

final class Delegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 12) { exit(1) }
        guard CommandLine.arguments.count == 2 else { return }
        let path = URL(fileURLWithPath: CommandLine.arguments[1])
        guard let data = try? Data(contentsOf: path),
              let batch = try? JSONDecoder().decode(Batch.self, from: data) else { return }
        Task {
            let status = await center.notificationSettings().authorizationStatus
            if status == .notDetermined && batch.plans.contains(where: { $0.active }) {
                try? JSONEncoder().encode(["permission":"not_determined"]).write(to: path.appendingPathExtension("status"), options: .atomic)
                _ = try? await center.requestAuthorization(options: [.alert, .sound])
                exit(0)
            }
            var results = [String:String]()
            let allowed = status == .authorized || status == .provisional
            let permission = allowed ? "authorized" : status == .denied ? "denied" : "not_determined"
            results["permission"] = permission
            let delivered = await center.deliveredNotifications()
            for plan in batch.plans {
                let message = "routine:\(plan.id):\(plan.due)"
                center.removePendingNotificationRequests(withIdentifiers: [plan.id])
                guard plan.active, allowed else {
                    let fired = delivered.contains {
                        $0.request.identifier == plan.id && $0.request.content.userInfo["message"] as? String == message
                    }
                    results[plan.id] = plan.active ? "in_app_only" : fired ? "already_delivered" : "removed"
                    continue
                }
                let content = UNMutableNotificationContent()
                content.title = "水族馆"
                content.body = plan.body
                content.sound = .default
                content.userInfo = ["agent":plan.agent, "message":message, "home":batch.home]
                do {
                    try await center.add(UNNotificationRequest(identifier: message, content: content, trigger: nil))
                    results[plan.id] = "accepted"
                } catch {
                    center.removePendingNotificationRequests(withIdentifiers: [plan.id])
                    results[plan.id] = "registration_failed"
                }
            }
            try? JSONEncoder().encode(results).write(to:path.appendingPathExtension("status"),options:.atomic)
            exit(0)
        }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        defer { done() }
        let info = response.notification.request.content.userInfo
        guard let home = info["home"] as? String, let agent = info["agent"] as? String,
              let message = info["message"] as? String else { return }
        let root = URL(fileURLWithPath: home)
        let dest = root.appendingPathComponent("notification-route.json")
        try? JSONEncoder().encode(["agent": agent, "message": message]).write(to: dest, options: .atomic)
        let client = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        if client.pathExtension == "app" {
            let config = NSWorkspace.OpenConfiguration()
            config.environment = ["PERSONAL_HOME":home]
            NSWorkspace.shared.openApplication(at: client, configuration: config)
        }
    }
}
let delegate = Delegate()
app.delegate = delegate
center.delegate = delegate
app.run()
