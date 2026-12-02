import WidgetKit
import SwiftUI
import AppIntents

// Widget de Racha. Con Apple ID gratis no hay App Group, así que lee de la nube: la app guarda los números en el
// perfil (src/lib/widget.ts) y la función `widget` los entrega a quien tenga el código (Perfil → Widget).

private let endpoint = URL(string: "https://aairqmvdavkupglmberx.supabase.co/functions/v1/widget")!
/// Clave pública "anon" (la misma de la web; la función no la exige, pero la puerta de Supabase la acepta)
private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFhaXJxbXZkYXZrdXBnbG1iZXJ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ0ODkxNzYsImV4cCI6MjExMDA2NTE3Nn0._VZiWGP1kCDoECebzqy6rnWaVHHk-bRtKUQuwMdjHtg"

// MARK: Datos

struct RachaData: Codable {
    let remaining: Double?
    let todayLimit: Double?
    let spentToday: Double?
    let duePending: Double?
    let budget: Double?
    let totalOut: Double?
    let streak: Int
    let currency: String
    let day: String?
}

private struct Reply: Decodable {
    let data: RachaData?
}

enum WidgetState {
    case noCode
    case badCode
    case offline
    case ok(RachaData, stale: Bool)
}

struct RachaEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
}

private let sample = RachaData(remaining: 1490, todayLimit: 64, spentToday: 23, duePending: 462, budget: 13050, totalOut: 11560, streak: 12, currency: "QAR", day: nil)

private func todayKey() -> String {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: Date())
}

/// Pide los números a la nube; si no hay conexión usa lo último que recibió (guardado en el propio widget)
private func load(code raw: String?) async -> WidgetState {
    let code = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    guard !code.isEmpty else { return .noCode }
    let cacheKey = "racha.widget.cache.\(code)"
    var req = URLRequest(url: endpoint)
    req.httpMethod = "POST"
    req.timeoutInterval = 12
    req.setValue(code, forHTTPHeaderField: "x-widget-code")
    req.setValue(anonKey, forHTTPHeaderField: "apikey")
    do {
        let (body, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if status == 400 || status == 404 { return .badCode }
        if status == 200, let reply = try? JSONDecoder().decode(Reply.self, from: body), let d = reply.data {
            if let enc = try? JSONEncoder().encode(d) { UserDefaults.standard.set(enc, forKey: cacheKey) }
            return .ok(d, stale: false)
        }
    } catch {}
    if let enc = UserDefaults.standard.data(forKey: cacheKey), let d = try? JSONDecoder().decode(RachaData.self, from: enc) {
        return .ok(d, stale: true)
    }
    return .offline
}

// MARK: Configuración (Editar widget → Código)

struct RachaWidgetConfig: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Racha"
    static var description = IntentDescription("Pega el código que te da Racha en Perfil → Widget.")

    @Parameter(title: "Código")
    var code: String?
}

struct RachaProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RachaEntry {
        RachaEntry(date: Date(), state: .ok(sample, stale: false))
    }

    func snapshot(for configuration: RachaWidgetConfig, in context: Context) async -> RachaEntry {
        if context.isPreview { return placeholder(in: context) }
        return RachaEntry(date: Date(), state: await load(code: configuration.code))
    }

    func timeline(for configuration: RachaWidgetConfig, in context: Context) async -> Timeline<RachaEntry> {
        let entry = RachaEntry(date: Date(), state: await load(code: configuration.code))
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(20 * 60)))
    }
}

// MARK: Estilo

private let bg = Color(red: 11 / 255, green: 11 / 255, blue: 20 / 255)
private let violet = Color(red: 139 / 255, green: 92 / 255, blue: 246 / 255)
private let pink = Color(red: 236 / 255, green: 72 / 255, blue: 153 / 255)
private let muted = Color(red: 163 / 255, green: 163 / 255, blue: 189 / 255)

private func money(_ n: Double) -> String {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.maximumFractionDigits = 0
    return f.string(from: NSNumber(value: n.rounded())) ?? "\(Int(n))"
}

/// Barra como la de la app: violeta→rosa, roja si te pasaste
struct Bar: View {
    let value: Double
    let total: Double
    var height: CGFloat = 6

    var body: some View {
        let ratio = total > 0 ? min(max(value / total, 0), 1) : (value > 0 ? 1 : 0)
        let over = value > total + 0.005
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.12))
                if over {
                    Capsule().fill(Color.red).frame(width: g.size.width)
                } else {
                    Capsule()
                        .fill(LinearGradient(colors: [violet, pink], startPoint: .leading, endPoint: .trailing))
                        .frame(width: max(ratio > 0 ? height : 0, g.size.width * ratio))
                }
            }
        }
        .frame(height: height)
    }
}

/// Lo de "hoy" solo vale si se calculó hoy; si no, se pide abrir la app
private func todayValues(_ d: RachaData) -> (spent: Double, limit: Double)? {
    guard let l = d.todayLimit, d.day == nil || d.day == todayKey() else { return nil }
    return (d.spentToday ?? 0, l)
}

// MARK: Vistas

struct MonthBlock: View {
    let d: RachaData
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text("Te quedan").font(.caption2).foregroundColor(muted)
                Spacer(minLength: 0)
                Text("🔥 \(d.streak)").font(.system(size: 13, weight: .heavy)).foregroundColor(.white)
            }
            if let r = d.remaining {
                Text("\(d.currency) \(money(r))").font(.system(size: 20, weight: .heavy)).foregroundColor(r < 0 ? .red : .white)
                    .minimumScaleFactor(0.6).lineLimit(1)
            } else {
                Text("Define tu ingreso en Racha").font(.caption).foregroundColor(.white)
            }
            if let out = d.totalOut, let b = d.budget {
                Bar(value: out, total: b)
                Text("Salió \(money(out)) de \(money(b))").font(.system(size: 9)).foregroundColor(muted).lineLimit(1).minimumScaleFactor(0.7)
            }
        }
    }
}

struct TodayBlock: View {
    let d: RachaData
    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let t = todayValues(d) {
                HStack {
                    Text("Hoy").font(.caption2.weight(.semibold)).foregroundColor(.white)
                    Spacer(minLength: 0)
                    Text("\(money(t.spent)) / \(money(t.limit))").font(.caption2.weight(.semibold)).foregroundColor(t.spent > t.limit + 0.005 ? .red : violet)
                }
                Bar(value: t.spent, total: t.limit)
            } else {
                Text("Hoy: abre Racha").font(.caption2).foregroundColor(muted)
            }
        }
    }
}

struct MessageView: View {
    let title: String
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 18, weight: .heavy)).foregroundColor(.white)
            Spacer(minLength: 0)
            Text(text).font(.caption).foregroundColor(.white).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

struct RachaWidgetView: View {
    @Environment(\.widgetFamily) var family
    let entry: RachaEntry

    var body: some View {
        switch family {
        case .accessoryInline: inline
        case .accessoryCircular: circular
        case .accessoryRectangular: rectangular
        default: home
        }
    }

    // Pantalla de inicio (pequeño y mediano)
    @ViewBuilder var home: some View {
        Group {
            switch entry.state {
            case .noCode:
                MessageView(title: "🔥 Racha", text: "Mantén presionado → Editar widget → pega tu código de Perfil → Widget")
            case .badCode:
                MessageView(title: "🔥 Racha", text: "Código no válido. Cópialo otra vez en Perfil → Widget")
            case .offline:
                MessageView(title: "🔥 Racha", text: "Sin conexión. Lo intento de nuevo en un rato")
            case .ok(let d, _):
                if family == .systemMedium {
                    HStack(alignment: .top, spacing: 14) {
                        MonthBlock(d: d)
                        VStack(alignment: .leading, spacing: 6) {
                            TodayBlock(d: d)
                            Spacer(minLength: 0)
                            if let p = d.duePending, p > 0 {
                                Text("📌 Por pagar").font(.caption2).foregroundColor(muted)
                                Text("\(d.currency) \(money(p))").font(.system(size: 15, weight: .bold)).foregroundColor(.white)
                            } else {
                                Text("✓ Fijos al día").font(.caption2.weight(.semibold)).foregroundColor(.green)
                            }
                        }
                    }
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        MonthBlock(d: d)
                        Spacer(minLength: 0)
                        TodayBlock(d: d)
                    }
                }
            }
        }
        .containerBackground(bg, for: .widget)
    }

    // Pantalla de bloqueo
    @ViewBuilder var inline: some View {
        Group {
            if case .ok(let d, _) = entry.state, let r = d.remaining {
                Text("🔥\(d.streak) · Te quedan \(money(r))")
            } else {
                Text("🔥 Racha")
            }
        }
        .containerBackground(Color.clear, for: .widget)
    }

    @ViewBuilder var circular: some View {
        Group {
            if case .ok(let d, _) = entry.state, let t = todayValues(d) {
                Gauge(value: min(t.spent, max(t.limit, 0.01)), in: 0...max(t.limit, 0.01)) {
                    Text("Hoy")
                } currentValueLabel: {
                    Text(money(max(t.limit - t.spent, 0)))
                }
                .gaugeStyle(.accessoryCircularCapacity)
            } else if case .ok(let d, _) = entry.state {
                Text("🔥\(d.streak)").font(.headline)
            } else {
                Text("🔥")
            }
        }
        .containerBackground(Color.clear, for: .widget)
    }

    @ViewBuilder var rectangular: some View {
        Group {
            if case .ok(let d, _) = entry.state {
                VStack(alignment: .leading, spacing: 2) {
                    if let r = d.remaining {
                        Text("Te quedan \(d.currency) \(money(r))").font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                    }
                    if let t = todayValues(d) {
                        Text("Hoy \(money(t.spent)) de \(money(t.limit)) · 🔥\(d.streak)").font(.caption).lineLimit(1)
                        ProgressView(value: min(t.spent, max(t.limit, 0.01)), total: max(t.limit, 0.01))
                    } else {
                        Text("🔥 \(d.streak) días").font(.caption)
                    }
                }
            } else {
                Text("🔥 Racha · pega tu código").font(.caption)
            }
        }
        .containerBackground(Color.clear, for: .widget)
    }
}

struct RachaWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "RachaWidget", intent: RachaWidgetConfig.self, provider: RachaProvider()) { entry in
            RachaWidgetView(entry: entry)
        }
        .configurationDisplayName("Racha")
        .description("Tu racha, lo que te queda y tu límite de hoy.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

@main
struct RachaWidgetBundle: WidgetBundle {
    var body: some Widget {
        RachaWidget()
    }
}
