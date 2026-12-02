import WidgetKit
import SwiftUI
import AppIntents

// Widget de Racha. Con Apple ID gratis no hay App Group, así que lee de la nube: la app guarda los números en el
// perfil (src/lib/widget.ts) y la función `widget` los entrega a quien tenga el código (Perfil → Widget).
// Al editar el widget se elige si muestra montos o solo barras con su estado, y qué barras.

private let endpoint = URL(string: "https://aairqmvdavkupglmberx.supabase.co/functions/v1/widget")!
/// Clave pública "anon" (la misma de la web; la función no la exige, pero la puerta de Supabase la acepta)
private let anonKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFhaXJxbXZkYXZrdXBnbG1iZXJ4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ0ODkxNzYsImV4cCI6MjExMDA2NTE3Nn0._VZiWGP1kCDoECebzqy6rnWaVHHk-bRtKUQuwMdjHtg"

// MARK: Datos

struct BudgetData: Codable {
    let name: String
    let spent: Double
    let limit: Double
}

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
    let budgets: [BudgetData]?
}

private struct Reply: Decodable {
    let data: RachaData?
}

enum WidgetState {
    case noCode
    case badCode
    case offline
    case ok(RachaData)
}

struct Options {
    var amounts = false
    var today = true
    var month = true
    var budgets = true
}

struct RachaEntry: TimelineEntry {
    let date: Date
    let state: WidgetState
    let options: Options
}

private let sample = RachaData(
    remaining: 1420, todayLimit: 64, spentToday: 38, duePending: 62, budget: 14575, totalOut: 13155, streak: 2, currency: "QAR", day: nil,
    budgets: [BudgetData(name: "Mercado", spent: 848, limit: 2000), BudgetData(name: "Transporte", spent: 74, limit: 500)]
)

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
            return .ok(d)
        }
    } catch {}
    if let enc = UserDefaults.standard.data(forKey: cacheKey), let d = try? JSONDecoder().decode(RachaData.self, from: enc) {
        return .ok(d)
    }
    return .offline
}

// MARK: Configuración (Editar widget)

struct RachaWidgetConfig: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Racha"
    static var description = IntentDescription("Pega el código de Perfil → Widget y elige qué mostrar.")

    @Parameter(title: "Código")
    var code: String?

    @Parameter(title: "Mostrar montos", default: false)
    var showAmounts: Bool

    @Parameter(title: "Barra de hoy", default: true)
    var showToday: Bool

    @Parameter(title: "Barra del mes", default: true)
    var showMonth: Bool

    @Parameter(title: "Presupuestos", default: true)
    var showBudgets: Bool

    var options: Options {
        Options(amounts: showAmounts, today: showToday, month: showMonth, budgets: showBudgets)
    }
}

struct RachaProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> RachaEntry {
        RachaEntry(date: Date(), state: .ok(sample), options: Options())
    }

    func snapshot(for configuration: RachaWidgetConfig, in context: Context) async -> RachaEntry {
        if context.isPreview { return RachaEntry(date: Date(), state: .ok(sample), options: configuration.options) }
        return RachaEntry(date: Date(), state: await load(code: configuration.code), options: configuration.options)
    }

    func timeline(for configuration: RachaWidgetConfig, in context: Context) async -> Timeline<RachaEntry> {
        let entry = RachaEntry(date: Date(), state: await load(code: configuration.code), options: configuration.options)
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(20 * 60)))
    }
}

// MARK: Estilo

private let bg = Color(red: 11 / 255, green: 11 / 255, blue: 20 / 255)
private let violet = Color(red: 139 / 255, green: 92 / 255, blue: 246 / 255)
private let lilac = Color(red: 167 / 255, green: 139 / 255, blue: 250 / 255)
private let pink = Color(red: 236 / 255, green: 72 / 255, blue: 153 / 255)
private let muted = Color(red: 163 / 255, green: 163 / 255, blue: 189 / 255)
private let good = Color(red: 52 / 255, green: 211 / 255, blue: 153 / 255)
private let warn = Color(red: 251 / 255, green: 191 / 255, blue: 36 / 255)
private let bad = Color(red: 248 / 255, green: 113 / 255, blue: 113 / 255)

private func money(_ n: Double) -> String {
    let f = NumberFormatter()
    f.numberStyle = .decimal
    f.maximumFractionDigits = 0
    return f.string(from: NSNumber(value: n.rounded())) ?? "\(Int(n))"
}

/// Una barra: lo que llevas de cuánto tienes
struct BarItem {
    let name: String
    let value: Double
    let total: Double

    var ratio: Double { total > 0 ? value / total : (value > 0 ? 2 : 0) }
    /// Mismo semáforo que los presupuestos de la app
    var status: (text: String, color: Color) {
        ratio > 1 ? ("Te pasaste", bad) : ratio >= 0.8 ? ("Cuidado", warn) : ("Vas bien", good)
    }
}

/// Lo de "hoy" solo vale si se calculó hoy
private func todayItem(_ d: RachaData) -> BarItem? {
    guard let l = d.todayLimit, d.day == nil || d.day == todayKey() else { return nil }
    return BarItem(name: "Hoy", value: d.spentToday ?? 0, total: l)
}

private func monthItem(_ d: RachaData) -> BarItem? {
    guard let out = d.totalOut, let b = d.budget else { return nil }
    return BarItem(name: "Este mes", value: out, total: b)
}

/// Las barras elegidas, en orden: hoy, mes, presupuestos
private func items(_ d: RachaData, _ o: Options, includeMonth: Bool = true) -> [BarItem] {
    var list: [BarItem] = []
    if o.today, let t = todayItem(d) { list.append(t) }
    if o.month, includeMonth, let m = monthItem(d) { list.append(m) }
    if o.budgets { list += (d.budgets ?? []).map { BarItem(name: $0.name, value: $0.spent, total: $0.limit) } }
    return list
}

/// Barra como la de la app: violeta→rosa, roja si te pasaste
struct Bar: View {
    let item: BarItem
    var height: CGFloat = 6

    var body: some View {
        let r = min(max(item.ratio, 0), 1)
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.12))
                if item.ratio > 1 {
                    Capsule().fill(bad).frame(width: g.size.width)
                } else {
                    Capsule()
                        .fill(LinearGradient(colors: [violet, pink], startPoint: .leading, endPoint: .trailing))
                        .frame(width: max(r > 0 ? height : 0, g.size.width * r))
                }
            }
        }
        .frame(height: height)
    }
}

/// Nombre + (montos o estado) + barra
struct BarRow: View {
    let item: BarItem
    let amounts: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(item.name).font(.system(size: 12, weight: .semibold)).foregroundColor(.white).lineLimit(1)
                Spacer(minLength: 2)
                if amounts {
                    Text("\(money(item.value)) / \(money(item.total))").font(.system(size: 11, weight: .semibold))
                        .foregroundColor(item.ratio > 1 ? bad : lilac).lineLimit(1).minimumScaleFactor(0.7)
                } else {
                    Text(item.status.text).font(.system(size: 11, weight: .semibold)).foregroundColor(item.status.color).lineLimit(1)
                }
            }
            Bar(item: item)
        }
    }
}

/// Encabezado: "Te quedan QAR X" con montos, o solo "Racha" sin montos
struct Header: View {
    let d: RachaData
    let amounts: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack {
                Text(amounts ? "Te quedan" : "Racha").font(.caption2).foregroundColor(muted)
                Spacer(minLength: 0)
                Text("🔥 \(d.streak)").font(.system(size: 13, weight: .heavy)).foregroundColor(.white)
            }
            if amounts, let r = d.remaining {
                Text("\(d.currency) \(money(r))").font(.system(size: 20, weight: .heavy)).foregroundColor(r < 0 ? bad : .white)
                    .minimumScaleFactor(0.6).lineLimit(1)
            }
        }
    }
}

struct MessageView: View {
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("🔥 Racha").font(.system(size: 18, weight: .heavy)).foregroundColor(.white)
            Spacer(minLength: 0)
            Text(text).font(.caption).foregroundColor(.white).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private let pickSomething = "Elige qué mostrar: mantén presionado → Editar widget"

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

    // MARK: Pantalla de inicio

    @ViewBuilder var home: some View {
        Group {
            switch entry.state {
            case .noCode:
                MessageView(text: "Mantén presionado → Editar widget → pega tu código de Perfil → Widget")
            case .badCode:
                MessageView(text: "Código no válido. Cópialo otra vez en Perfil → Widget")
            case .offline:
                MessageView(text: "Sin conexión. Lo intento de nuevo en un rato")
            case .ok(let d):
                if family == .systemMedium { medium(d) } else { small(d) }
            }
        }
        .containerBackground(bg, for: .widget)
    }

    @ViewBuilder func small(_ d: RachaData) -> some View {
        let o = entry.options
        let list = Array(items(d, o).prefix(o.amounts ? 2 : 3))
        VStack(alignment: .leading, spacing: 7) {
            Header(d: d, amounts: o.amounts)
            if list.isEmpty {
                Spacer(minLength: 0)
                Text(pickSomething).font(.caption2).foregroundColor(muted)
            } else {
                Spacer(minLength: 0)
                ForEach(Array(list.enumerated()), id: \.offset) { _, it in BarRow(item: it, amounts: o.amounts) }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder func medium(_ d: RachaData) -> some View {
        let o = entry.options
        if o.amounts {
            // Izquierda: lo que te queda y el mes; derecha: hoy y presupuestos
            let right = Array(items(d, o, includeMonth: false).prefix(3))
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 5) {
                    Header(d: d, amounts: true)
                    if o.month, let m = monthItem(d) {
                        Bar(item: m)
                        Text("Salió \(money(m.value)) de \(money(m.total))").font(.system(size: 9)).foregroundColor(muted).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    if let p = d.duePending, p > 0 {
                        Text("📌 Por pagar \(d.currency) \(money(p))").font(.system(size: 10, weight: .semibold)).foregroundColor(.white).lineLimit(1)
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(right.enumerated()), id: \.offset) { _, it in BarRow(item: it, amounts: true) }
                    Spacer(minLength: 0)
                }
            }
        } else {
            let list = Array(items(d, o).prefix(5))
            let left = Array(list.prefix(2))
            let right = Array(list.dropFirst(2))
            if list.isEmpty {
                VStack(alignment: .leading) {
                    Header(d: d, amounts: false)
                    Spacer(minLength: 0)
                    Text(pickSomething).font(.caption2).foregroundColor(muted)
                }
            } else {
                HStack(alignment: .top, spacing: 14) {
                    VStack(alignment: .leading, spacing: 9) {
                        Header(d: d, amounts: false)
                        ForEach(Array(left.enumerated()), id: \.offset) { _, it in BarRow(item: it, amounts: false) }
                        Spacer(minLength: 0)
                    }
                    VStack(alignment: .leading, spacing: 9) {
                        ForEach(Array(right.enumerated()), id: \.offset) { _, it in BarRow(item: it, amounts: false) }
                        Spacer(minLength: 0)
                    }
                }
            }
        }
    }

    // MARK: Pantalla de bloqueo

    @ViewBuilder var inline: some View {
        Group {
            if case .ok(let d) = entry.state {
                if entry.options.amounts, let r = d.remaining {
                    Text("🔥\(d.streak) · Te quedan \(money(r))")
                } else if let t = todayItem(d) {
                    Text("🔥\(d.streak) · Hoy: \(t.status.text)")
                } else {
                    Text("🔥 \(d.streak) días")
                }
            } else {
                Text("🔥 Racha")
            }
        }
        .containerBackground(Color.clear, for: .widget)
    }

    @ViewBuilder var circular: some View {
        Group {
            if case .ok(let d) = entry.state, let t = todayItem(d) {
                Gauge(value: min(t.value, max(t.total, 0.01)), in: 0...max(t.total, 0.01)) {
                    Text("Hoy")
                } currentValueLabel: {
                    if entry.options.amounts {
                        Text(money(max(t.total - t.value, 0)))
                    } else {
                        Text("Hoy").font(.system(size: 11, weight: .bold))
                    }
                }
                .gaugeStyle(.accessoryCircularCapacity)
            } else if case .ok(let d) = entry.state {
                Text("🔥\(d.streak)").font(.headline)
            } else {
                Text("🔥")
            }
        }
        .containerBackground(Color.clear, for: .widget)
    }

    @ViewBuilder var rectangular: some View {
        Group {
            if case .ok(let d) = entry.state {
                let o = entry.options
                let list = items(d, o)
                VStack(alignment: .leading, spacing: 3) {
                    if let first = list.first {
                        HStack {
                            Text("🔥\(d.streak) · \(first.name)").font(.system(size: 13, weight: .semibold)).lineLimit(1)
                            Spacer(minLength: 2)
                            Text(o.amounts ? "\(money(first.value)) / \(money(first.total))" : first.status.text)
                                .font(.system(size: 11, weight: .semibold)).lineLimit(1)
                        }
                        ProgressView(value: min(first.value, max(first.total, 0.01)), total: max(first.total, 0.01))
                        if list.count > 1 {
                            let second = list[1]
                            HStack {
                                Text(second.name).font(.system(size: 11)).lineLimit(1)
                                Spacer(minLength: 2)
                                Text(o.amounts ? "\(money(second.value)) / \(money(second.total))" : second.status.text).font(.system(size: 11)).lineLimit(1)
                            }
                        } else if o.amounts, let r = d.remaining {
                            Text("Te quedan \(d.currency) \(money(r))").font(.system(size: 11)).lineLimit(1)
                        }
                    } else {
                        Text("🔥 \(d.streak) días").font(.headline)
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
        .description("Tu racha y tus barras de hoy, del mes y de presupuestos. Con o sin montos.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}

@main
struct RachaWidgetBundle: WidgetBundle {
    var body: some Widget {
        RachaWidget()
    }
}
