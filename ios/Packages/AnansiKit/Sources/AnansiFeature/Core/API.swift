import Foundation

// Anansi's phone API: `/api/v1/*` on the user's server, `Authorization: Bearer ank_…`, JSON in and out (a file
// upload's body is the file itself). The key is created on the web (Profile → Devices) and reaches the phone as an
// `anansi://connect` link. This file builds the requests and reads the errors; it never touches the network.
// The server side is anansi/src/routes/api.v1.*.ts.

nonisolated enum API {
    /// One request, before the server and the key are added.
    struct Endpoint: Equatable, Sendable {
        var method: String
        var path: String
        var query: [URLQueryItem] = []
        var body: Data?
        var contentType: String?
    }

    /// The full URL of an endpoint on `server` (an origin like `https://anansi.example.com`).
    static func url(server: URL, _ endpoint: Endpoint) -> URL? {
        var parts = URLComponents(url: server.appending(path: endpoint.path), resolvingAgainstBaseURL: false)
        if !endpoint.query.isEmpty { parts?.queryItems = endpoint.query }
        return parts?.url
    }

    /// Accepts `https://host[/path]` (or `http://` for a dev server), trimmed; keeps only the origin.
    static func parseServer(_ string: String) -> URL? {
        let trimmed = string.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = url.host(), !host.isEmpty
        else { return nil }
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = host
        parts.port = url.port
        return parts.url
    }

    static func isKey(_ string: String) -> Bool {
        let key = string.trimmingCharacters(in: .whitespacesAndNewlines)
        return key.hasPrefix("ank_") && (20...100).contains(key.count)
    }

    static func json<T: Encodable>(_ value: T) -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? encoder.encode(value)) ?? Data("{}".utf8)
    }

    private static func get(_ path: String, query: [URLQueryItem] = []) -> Endpoint {
        Endpoint(method: "GET", path: path, query: query)
    }

    private static func send<T: Encodable>(_ method: String, _ path: String, _ body: T) -> Endpoint {
        Endpoint(method: method, path: path, body: json(body), contentType: "application/json")
    }

    private static func bare(_ method: String, _ path: String) -> Endpoint {
        Endpoint(method: method, path: path)
    }

    // MARK: Endpoints

    static func me() -> Endpoint { get("api/v1/me") }

    static func pulse(day: LocalDay) -> Endpoint {
        get("api/v1/pulse", query: [URLQueryItem(name: "day", value: day.string)])
    }

    static func week(day: LocalDay) -> Endpoint { get("api/v1/weeks/\(day.string)") }

    static func startWeek(day: LocalDay, templateId: String? = nil) -> Endpoint {
        send("POST", "api/v1/weeks/\(day.string)", StartWeek(templateId: templateId))
    }

    static func addSyncItem(weeklySyncId: String, trackingItemId: String) -> Endpoint {
        send("POST", "api/v1/syncs/\(weeklySyncId)/items", ["trackingItemId": trackingItemId])
    }

    static func reorderSyncItems(weeklySyncId: String, ids: [String]) -> Endpoint {
        send("PUT", "api/v1/syncs/\(weeklySyncId)/order", ["ids": ids])
    }

    static func setSyncItemText(_ id: String, text: String) -> Endpoint {
        send("PATCH", "api/v1/sync-items/\(id)", ["textContent": text])
    }

    static func removeSyncItem(_ id: String) -> Endpoint { bare("DELETE", "api/v1/sync-items/\(id)") }

    /// The body is the file, sent separately (from disk).
    static func uploadAttachment(syncItemId: String, fileName: String, fileType: String, contentType: String) -> Endpoint {
        Endpoint(method: "POST", path: "api/v1/sync-items/\(syncItemId)/attachments",
                 query: [URLQueryItem(name: "fileName", value: fileName), URLQueryItem(name: "fileType", value: fileType)],
                 contentType: contentType)
    }

    static func attachment(_ id: String) -> Endpoint { get("api/v1/attachments/\(id)") }

    static func deleteAttachment(_ id: String) -> Endpoint { bare("DELETE", "api/v1/attachments/\(id)") }

    static func trackingItems() -> Endpoint { get("api/v1/tracking-items") }

    static func createTrackingItem(title: String, description: String?, goalId: String?) -> Endpoint {
        send("POST", "api/v1/tracking-items", TrackingItemFields(title: title, description: description, goalId: goalId))
    }

    static func updateTrackingItem(_ id: String, title: String, description: String?, goalId: String?) -> Endpoint {
        send("PATCH", "api/v1/tracking-items/\(id)", TrackingItemFields(title: title, description: description, goalId: goalId))
    }

    static func deleteTrackingItem(_ id: String) -> Endpoint { bare("DELETE", "api/v1/tracking-items/\(id)") }

    static func setOverlay(_ id: String, overlay: Overlay) -> Endpoint {
        send("PUT", "api/v1/tracking-items/\(id)/overlay", ["overlay": overlay])
    }

    static func clearOverlay(_ id: String) -> Endpoint { bare("DELETE", "api/v1/tracking-items/\(id)/overlay") }

    static func latestPicture(_ trackingItemId: String, excluding syncItemId: String?) -> Endpoint {
        get("api/v1/tracking-items/\(trackingItemId)/latest-picture",
            query: syncItemId.map { [URLQueryItem(name: "exclude", value: $0)] } ?? [])
    }

    /// One item over time: every week that recorded something for it, oldest first.
    static func itemHistory(_ trackingItemId: String) -> Endpoint { get("api/v1/tracking-items/\(trackingItemId)/history") }

    static func templates() -> Endpoint { get("api/v1/templates") }

    static func createTemplate(name: String, isDefault: Bool) -> Endpoint {
        send("POST", "api/v1/templates", NewTemplate(name: name, isDefault: isDefault))
    }

    static func setTemplateItems(_ templateId: String, trackingItemIds: [String]) -> Endpoint {
        send("PUT", "api/v1/templates/\(templateId)/items", ["trackingItemIds": trackingItemIds])
    }

    static func goals() -> Endpoint { get("api/v1/goals") }

    /// Every active goal with its tasks, progress, values and life chapters (the Goals screen).
    static func goalBoard() -> Endpoint { get("api/v1/goals/board") }

    static func setTaskCompleted(_ id: String, completed: Bool) -> Endpoint {
        send("PATCH", "api/v1/tasks/\(id)", ["completed": completed])
    }

    // MARK: Life

    static func life() -> Endpoint { get("api/v1/life") }

    static func setLife(birthDate: LocalDay?, lifeExpectancyYears: Int?) -> Endpoint {
        send("PUT", "api/v1/life", LifeSettingsBody(birthDate: birthDate?.string, lifeExpectancyYears: lifeExpectancyYears))
    }

    static func lifeWeek(day: LocalDay) -> Endpoint { get("api/v1/life/weeks/\(day.string)") }

    static func createChapter(_ fields: ChapterFields) -> Endpoint { send("POST", "api/v1/life/chapters", fields) }

    static func updateChapter(_ id: String, _ fields: ChapterFields) -> Endpoint {
        send("PATCH", "api/v1/life/chapters/\(id)", fields)
    }

    static func deleteChapter(_ id: String) -> Endpoint { bare("DELETE", "api/v1/life/chapters/\(id)") }

    // MARK: Journal

    static func journal(day: LocalDay) -> Endpoint { get("api/v1/journal/\(day.string)") }

    /// A field passed replaces what the day holds; a nil one is left out of the body and stays as it is.
    static func writeJournal(day: LocalDay, content: String?, highlights: [String]?) -> Endpoint {
        send("PUT", "api/v1/journal/\(day.string)", JournalFields(content: content, highlights: highlights))
    }

    static func deleteJournal(day: LocalDay) -> Endpoint { bare("DELETE", "api/v1/journal/\(day.string)") }

    /// Entries, newest day first. `personId` keeps the days that mention that person, `query` the days whose text
    /// has those words.
    static func journalList(from: LocalDay? = nil, to: LocalDay? = nil, personId: String? = nil, query: String? = nil,
                            limit: Int? = nil) -> Endpoint {
        var items: [URLQueryItem] = []
        if let from { items.append(URLQueryItem(name: "from", value: from.string)) }
        if let to { items.append(URLQueryItem(name: "to", value: to.string)) }
        if let personId { items.append(URLQueryItem(name: "personId", value: personId)) }
        if let query, !query.isEmpty { items.append(URLQueryItem(name: "q", value: query)) }
        if let limit { items.append(URLQueryItem(name: "limit", value: String(limit))) }
        return get("api/v1/journal", query: items)
    }

    /// The body is the file, sent separately (from disk). Starts the day's entry when there is none.
    static func uploadJournalAttachment(day: LocalDay, fileName: String, fileType: String, contentType: String) -> Endpoint {
        Endpoint(method: "POST", path: "api/v1/journal/\(day.string)/attachments",
                 query: [URLQueryItem(name: "fileName", value: fileName), URLQueryItem(name: "fileType", value: fileType)],
                 contentType: contentType)
    }

    static func people() -> Endpoint { get("api/v1/people") }

    /// Someone new, from a card in Contacts: they start in To process.
    static func createPerson(name: String, nickname: String?) -> Endpoint {
        send("POST", "api/v1/people", NewPerson(name: name, nickname: nickname))
    }

    /// One sync with a linked card: the card as it is now; the answer is the card both sides hold now.
    static func syncContact(personId: String, contactId: String, fields: ContactFields) -> Endpoint {
        send("POST", "api/v1/people/\(personId)/contact", ContactSyncBody(contactId: contactId, fields: fields))
    }

    static func unlinkContact(personId: String) -> Endpoint { bare("DELETE", "api/v1/people/\(personId)/contact") }

    /// Apple Health, a few days at a time; each day replaces what the server had for it (Core/Health.swift).
    static func sendHealthDays(_ days: [HealthDay]) -> Endpoint {
        send("PUT", "api/v1/health/days", HealthDays(days: days))
    }

    // MARK: Captures

    /// The moment a capture was made, as the server reads it (ISO 8601, UTC, with milliseconds).
    static func instant(_ date: Date) -> String {
        Date.ISO8601FormatStyle(includingFractionalSeconds: true).format(date)
    }

    /// A transcript longer than this goes in its own PATCH rather than in the upload's query string.
    static let transcriptInQueryMax = 1_500

    static func captures(limit: Int = 50) -> Endpoint {
        get("api/v1/captures", query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// `clientId` is the outbox op's id: a send repeated after a lost answer gets the capture the first one made.
    static func createCapture(text: String, questionId: String?, capturedAt: Date, clientId: String? = nil) -> Endpoint {
        send("POST", "api/v1/captures", NewCapture(text: text, questionId: questionId, capturedAt: instant(capturedAt),
                                                    clientId: clientId, device: CaptureDevice.iphone.rawValue))
    }

    /// A recording's Content-Type and name by its file: a WAV (what the server's transcriber takes), or an `.m4a`
    /// queued by a build that recorded AAC (the server keeps it, and its transcriber refuses it).
    static func voiceFormat(localFile: String) -> (contentType: String, fileName: String) {
        localFile.lowercased().hasSuffix(".m4a") ? ("audio/mp4", "Voice note.m4a") : ("audio/wav", "Voice note.wav")
    }

    /// The body is the recording, sent separately (from disk). `transcript` rides only with ops queued by builds
    /// that transcribed on the phone.
    static func uploadVoiceCapture(questionId: String?, capturedAt: Date, durationMs: Int, transcript: String?,
                                   localFile: String = "recording.wav", clientId: String? = nil,
                                   clientLog: String? = nil, device: CaptureDevice = .iphone) -> Endpoint {
        let format = voiceFormat(localFile: localFile)
        var query = [URLQueryItem(name: "capturedAt", value: instant(capturedAt)),
                     URLQueryItem(name: "durationMs", value: String(max(0, durationMs))),
                     URLQueryItem(name: "fileName", value: format.fileName)]
        if let clientId { query.append(URLQueryItem(name: "clientId", value: clientId)) }
        // Which device recorded it: the Apple Watch's notes reach the server through this phone too.
        query.append(URLQueryItem(name: "device", value: device.rawValue))
        // The recording log (`RecordingLog`), kept with the note on the server to see how the recording went.
        if let clientLog, !clientLog.isEmpty { query.append(URLQueryItem(name: "clientLog", value: clientLog)) }
        if let questionId { query.append(URLQueryItem(name: "questionId", value: questionId)) }
        if let transcript, transcript.count <= transcriptInQueryMax {
            query.append(URLQueryItem(name: "transcript", value: transcript))
        }
        return Endpoint(method: "POST", path: "api/v1/captures/voice", query: query, contentType: format.contentType)
    }

    static func setCaptureTranscript(_ id: String, transcript: String) -> Endpoint {
        send("PATCH", "api/v1/captures/\(id)", ["transcript": transcript])
    }

    /// The open questions, for the question picker.
    static func openQuestions() -> Endpoint { get("api/v1/open-questions") }

    // MARK: Bodies

    struct NewPerson: Encodable {
        var name: String
        var nickname: String?
    }

    struct ContactSyncBody: Encodable {
        var contactId: String
        var fields: ContactFields
    }

    /// Birth date and life expectancy; a field left nil is left out and stays as it is.
    struct LifeSettingsBody: Encodable {
        var birthDate: String?
        var lifeExpectancyYears: Int?
    }

    /// A whole chapter, as the editor saves it: a nil start or end is sent as `null` (since birth, until the end),
    /// a nil emoji or notes clears them, `goalIds` and `viewIds` replace the sets.
    struct ChapterFields: Encodable, Equatable {
        var title: String
        var emoji: String?
        var color: String
        var notes: String?
        var startDay: LocalDay?
        var endDay: LocalDay?
        var goalIds: [String]
        var viewIds: [String]

        enum CodingKeys: String, CodingKey { case title, emoji, color, notes, startDay, endDay, goalIds, viewIds }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(title, forKey: .title)
            let emoji = self.emoji?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let emoji, !emoji.isEmpty { try container.encode(emoji, forKey: .emoji) } else { try container.encodeNil(forKey: .emoji) }
            try container.encode(color, forKey: .color)
            let notes = self.notes?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let notes, !notes.isEmpty { try container.encode(notes, forKey: .notes) } else { try container.encodeNil(forKey: .notes) }
            if let startDay { try container.encode(startDay.string, forKey: .startDay) } else { try container.encodeNil(forKey: .startDay) }
            if let endDay { try container.encode(endDay.string, forKey: .endDay) } else { try container.encodeNil(forKey: .endDay) }
            try container.encode(goalIds, forKey: .goalIds)
            try container.encode(viewIds, forKey: .viewIds)
        }
    }

    struct NewCapture: Encodable {
        var text: String
        var questionId: String?
        var capturedAt: String
        var clientId: String?
        var device: String?
    }

    struct HealthDays: Encodable {
        var days: [HealthDay]
    }

    struct StartWeek: Encodable {
        var templateId: String?
    }

    struct NewTemplate: Encodable {
        var name: String
        var isDefault: Bool
    }

    /// A journal write: only the fields that are set are sent.
    struct JournalFields: Encodable {
        var content: String?
        var highlights: [String]?
    }

    /// Title, description and goal; a nil description or goal is sent as `null`, which clears it.
    struct TrackingItemFields: Encodable {
        var title: String
        var description: String?
        var goalId: String?

        enum CodingKeys: String, CodingKey { case title, description, goalId }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(title, forKey: .title)
            let trimmed = description?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let trimmed, !trimmed.isEmpty {
                try container.encode(trimmed, forKey: .description)
            } else {
                try container.encodeNil(forKey: .description)
            }
            if let goalId { try container.encode(goalId, forKey: .goalId) } else { try container.encodeNil(forKey: .goalId) }
        }
    }

    // MARK: Answers

    private struct ErrorBody: Decodable {
        struct Detail: Decodable {
            var code: String
            var message: String
        }

        var error: Detail
    }

    /// The error for a non-2xx answer, from the server's `{ "error": { code, message } }` when it sent one.
    static func error(status: Int, body: Data) -> APIError {
        if let decoded = try? JSONDecoder().decode(ErrorBody.self, from: body) {
            return APIError(status: status, code: decoded.error.code, message: decoded.error.message)
        }
        return APIError(status: status, code: status == 401 ? "UNAUTHORIZED" : "HTTP_\(status)",
                        message: "Anansi answered HTTP \(status).")
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: data)
        } catch {
            throw APIError(status: 200, code: "DECODING", message: "Unexpected answer shape for \(T.self): \(error)")
        }
    }
}

nonisolated struct APIError: Error, Equatable, Sendable, LocalizedError {
    /// HTTP status, or 0 when no answer came back.
    var status: Int
    var code: String
    var message: String

    static let notConnected = APIError(status: 0, code: "NOT_CONNECTED", message: "This phone isn't connected to Anansi yet.")

    static func offline(_ message: String) -> APIError {
        APIError(status: 0, code: "OFFLINE", message: message)
    }

    var errorDescription: String? {
        switch code {
        case "UNAUTHORIZED": "Anansi didn't accept this phone's key. Connect it again from Settings."
        default: message
        }
    }

    var isUnauthorized: Bool { status == 401 }

    /// Whether the same request can work later: the network, a revoked key being replaced, a busy server. A
    /// rejected input or a record that is gone won't.
    var isRetryable: Bool {
        status == 0 || status == 401 || status == 408 || status == 429 || status >= 500
    }
}

/// `anansi://connect?server=…&key=…`, what the web's Devices panel encodes in its QR code.
nonisolated struct ConnectLink: Equatable, Sendable {
    var server: URL
    var key: String

    init(server: URL, key: String) {
        self.server = server
        self.key = key
    }

    init?(_ url: URL) {
        guard url.scheme?.lowercased() == "anansi", url.host()?.lowercased() == "connect",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let serverText = items.first(where: { $0.name == "server" })?.value,
              let server = API.parseServer(serverText),
              let key = items.first(where: { $0.name == "key" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines),
              API.isKey(key)
        else { return nil }
        self.init(server: server, key: key)
    }

    init?(string: String) {
        guard let url = URL(string: string.trimmingCharacters(in: .whitespacesAndNewlines)) else { return nil }
        self.init(url)
    }
}
