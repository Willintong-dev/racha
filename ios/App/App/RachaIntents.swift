import AppIntents
import Foundation
import UserNotifications

/// Acción de Atajos "Registrar SMS en Racha": aparece sola en la app Atajos al instalar Racha (no hay que
/// armar ningún atajo). La automatización "Al recibir un mensaje" le pasa el SMS y esta acción lo manda a
/// la Edge Function `ingest-sms` con el código personal que la app guardó (Capacitor Preferences →
/// UserDefaults con el prefijo "CapacitorStorage.").
@available(iOS 16.0, *)
struct RegistrarSmsIntent: AppIntent {
    static let title: LocalizedStringResource = "Registrar SMS en Racha"
    static let description = IntentDescription("Lee el SMS del banco y registra el gasto o ingreso en Racha.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Mensaje")
    var mensaje: String

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let defaults = UserDefaults.standard
        guard
            let token = defaults.string(forKey: "CapacitorStorage.sms.token"), !token.isEmpty,
            let endpoint = defaults.string(forKey: "CapacitorStorage.sms.endpoint"),
            let url = URL(string: endpoint)
        else {
            let msg = "Abre Racha → Registro desde SMS y actívalo"
            return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 20
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["text": mensaje])

        let msg: String
        var status = "error"
        do {
            let (data, _) = try await URLSession.shared.data(for: request)
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            msg = (json?["message"] as? String) ?? "Racha recibió el SMS"
            status = (json?["status"] as? String) ?? "error"
        } catch {
            msg = "Sin conexión: el SMS no se registró"
        }
        await RachaNotifier.post(status: status, message: msg)
        return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
    }
}

/// Acción de Atajos "Cargar SMS del mes en Racha": recibe los SMS que encontró "Buscar mensajes" (remitente del
/// banco, últimos días) y los manda todos juntos a `ingest-sms`. El servidor registra solo los que son desde el último
/// día de pago, salta los ya cargados y deja "por revisar" los que chocan con uno anotado a mano.
/// La app lo abre con el botón "Cargar SMS desde el …" (shortcuts://run-shortcut?name=Racha cargar SMS).
@available(iOS 16.0, *)
struct CargarSmsIntent: AppIntent {
    static let title: LocalizedStringResource = "Cargar SMS del mes en Racha"
    static let description = IntentDescription("Registra en Racha los SMS del banco desde tu último día de pago.")
    static let openAppWhenRun: Bool = false

    @Parameter(title: "Mensajes")
    var mensajes: [String]

    /// Fecha en que llegó cada mensaje (Message • Date), en el mismo orden. Los cheques de CBQ no traen fecha
    /// en el texto: sin esto se saltan. Se recibe como texto (Atajos siempre puede convertir una fecha a texto,
    /// en el formato del iPhone) y se lee con NSDataDetector.
    @Parameter(title: "Fechas")
    var fechas: [String]?

    /// "2026-12-01", "Dec 1, 2026 at 3:00 PM", "1 dic 2026, 15:00"… → Date
    private func leerFecha(_ texto: String) -> Date? {
        let t = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return nil }
        if let d = ISO8601DateFormatter().date(from: t) { return d }
        let iso = DateFormatter()
        iso.locale = Locale(identifier: "en_US_POSIX")
        iso.dateFormat = "yyyy-MM-dd"
        if t.count >= 10, let d = iso.date(from: String(t.prefix(10))) { return d }
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue)
        return detector?.firstMatch(in: t, options: [], range: NSRange(t.startIndex..., in: t))?.date
    }

    func perform() async throws -> some IntentResult & ReturnsValue<String> & ProvidesDialog {
        let defaults = UserDefaults.standard
        guard
            let token = defaults.string(forKey: "CapacitorStorage.sms.token"), !token.isEmpty,
            let endpoint = defaults.string(forKey: "CapacitorStorage.sms.endpoint"),
            let url = URL(string: endpoint)
        else {
            let msg = "Abre Racha → Registro desde SMS y actívalo"
            return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
        }
        let fmt = DateFormatter()
        fmt.calendar = Calendar(identifier: .gregorian)
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "yyyy-MM-dd"

        // Cada SMS con su fecha. Las dos listas salen de los mismos mensajes y en el mismo orden: se emparejan por
        // posición. Si llegan menos fechas que mensajes, los que no tienen fecha van sin ella (el servidor usa la
        // del texto del SMS, si la trae). Una sola fecha para muchos mensajes no se usa (sería un error del atajo).
        let dias = (fechas ?? []).map { leerFecha($0) }
        let usarFechas = dias.count == mensajes.count || dias.count > 1
        var textos: [[String: String]] = []
        var fechasUsadas = 0
        for (i, texto) in mensajes.enumerated() where !texto.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            var item = ["text": texto]
            if usarFechas, i < dias.count, let d = dias[i] {
                item["date"] = fmt.string(from: d)
                fechasUsadas += 1
            }
            textos.append(item)
        }
        let recibido = "Recibí \(mensajes.count) mensajes y \(fechas?.count ?? 0) fechas (\(fechasUsadas) leídas)"
        if textos.isEmpty {
            let msg = "No encontré SMS del banco: revisa el filtro del atajo\n\(recibido)"
            return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
        }

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 60
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["messages": textos, "today": fmt.string(from: Date())])

        var msg: String
        var status = "error"
        do {
            let (data, _) = try await URLSession.shared.data(for: request)
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            msg = (json?["message"] as? String) ?? "Racha recibió los SMS"
            status = (json?["status"] as? String) ?? "error"
            if (json?["pending"] as? Int ?? 0) > 0 { status = "pending" }
        } catch {
            msg = "Sin conexión: no se cargaron los SMS"
        }
        msg += "\n\(recibido)"
        await RachaNotifier.post(status: status, message: msg, batch: true)
        return .result(value: msg, dialog: IntentDialog(stringLiteral: msg))
    }
}

/// Notificación propia de Racha con el resultado del SMS (local: la crea el iPhone, no necesita servidor ni cuenta paga).
/// Registrado → "✓ Registrado"; por revisar → "🕓 SMS por revisar" (al tocarla abre la revisión); error → "Racha no pudo registrar".
/// Ignorados (publicidad, OTP) y duplicados no avisan.
enum RachaNotifier {
    static func post(status: String, message: String, batch: Bool = false) async {
        let title: String
        var body = message
        switch status {
        case "created" where batch:
            title = "📥 SMS cargados en Racha"
            body = body.replacingOccurrences(of: "📥 ", with: "")
        case "pending" where batch:
            title = "📥 SMS cargados: revisa algunos"
            body = body.replacingOccurrences(of: "📥 ", with: "")
        case "created":
            title = "✓ Registrado en Racha"
            if body.hasPrefix("✓ ") { body = String(body.dropFirst(2)) }
        case "pending":
            title = "🕓 SMS por revisar"
            body = body.replacingOccurrences(of: "📩 Por revisar: ", with: "")
        case "error":
            title = "Racha no pudo registrar el SMS"
        default:
            return
        }
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        if status == "pending" { content.userInfo = ["open": "review"] }
        let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        try? await center.add(request)
    }
}

/// Hace que la acción aparezca en Atajos sin que el usuario tenga que hacer nada.
@available(iOS 16.0, *)
struct RachaShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: RegistrarSmsIntent(), phrases: ["Registrar SMS en \(.applicationName)"])
        AppShortcut(intent: CargarSmsIntent(), phrases: ["Cargar SMS del mes en \(.applicationName)"])
    }
}
