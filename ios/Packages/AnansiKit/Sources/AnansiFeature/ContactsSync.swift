@preconcurrency import Contacts
import Foundation
import Observation

/// Anansi's people ↔ the phone's Contacts, both ways, for the cards the user links (Settings → Contacts).
///
/// Only the cards the user lets Anansi see are reachable (iOS's limited access), and only the ones linked to a person
/// sync. A sync sends each linked card as it is (`POST /api/v1/people/{id}/contact`); the server merges it with
/// Anansi's side against the last agreed state (src/lib/contact.ts) and answers the card both should hold, and the
/// fields that answer changes are written onto the card. It runs when the app comes forward, after a link, and
/// whenever Contacts changes while the app is open (our own write included, which then finds nothing to do).
@Observable
final class ContactsSync {
    static let shared = ContactsSync()

    private(set) var status: CNAuthorizationStatus = CNContactStore.authorizationStatus(for: .contacts)
    private(set) var people: [PersonRef] = []
    private(set) var cards: [ContactCardSummary] = []
    private(set) var isSyncing = false
    private(set) var lastSynced: Date?
    private(set) var lastError: String?
    /// Linked people whose card this phone cannot see (not shared with Anansi, or deleted).
    private(set) var missing: Set<String> = []

    @ObservationIgnored private let bridge = ContactsBridge()
    @ObservationIgnored private var observing = false
    @ObservationIgnored private var again = false
    @ObservationIgnored private var pending: Task<Void, Never>?

    var canRead: Bool { status == .authorized || status == .limited }

    /// At launch: follow Contacts' changes, and sync once if anything is linked.
    func start() {
        guard !observing else { return }
        observing = true
        _ = NotificationCenter.default.addObserver(forName: .CNContactStoreDidChange, object: nil, queue: .main) { @Sendable _ in
            Task { @MainActor in ContactsSync.shared.changed() }
        }
    }

    func requestAccess() async {
        do {
            _ = try await bridge.requestAccess()
        } catch {
            lastError = error.localizedDescription
        }
        status = CNContactStore.authorizationStatus(for: .contacts)
        await reload()
    }

    /// Reads the people and the cards this phone can see.
    func reload() async {
        status = CNContactStore.authorizationStatus(for: .contacts)
        guard Connection.shared.isConnected else { return }
        do {
            people = try await APIClient.shared.people()
            if canRead { cards = try await bridge.summaries() }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }

    func card(_ id: String?) -> ContactCardSummary? {
        guard let id else { return nil }
        return cards.first { $0.id == id }
    }

    /// The cards no person is linked to, for "Add to Anansi".
    var unlinkedCards: [ContactCardSummary] {
        let linked = Set(people.compactMap(\.contactId))
        return cards.filter { !linked.contains($0.id) }
    }

    /// The cards that might be this person, best first.
    func suggestions(for person: PersonRef) -> [ContactCardSummary] {
        let linked = Set(people.compactMap(\.contactId))
        let open: [ContactCardSummary] = cards.filter { !linked.contains($0.id) }
        var scored: [(card: ContactCardSummary, score: Int)] = []
        for card in open {
            let score = ContactRules.match(personName: person.name, nickname: person.nickname,
                                           contactName: card.name, contactNickname: card.nickname)
            scored.append((card, score))
        }
        scored.sort { a, b in
            if a.score != b.score { return a.score > b.score }
            return a.card.name.localizedCompare(b.card.name) == .orderedAscending
        }
        return scored.map { $0.card }
    }

    func link(_ person: PersonRef, to card: ContactCardSummary) async {
        await sync(person.id, contactId: card.id)
        await reload()
    }

    func unlink(_ person: PersonRef) async {
        do {
            try await APIClient.shared.data(API.unlinkContact(personId: person.id))
        } catch {
            lastError = error.localizedDescription
        }
        await reload()
    }

    /// A card that is nobody in Anansi yet becomes a person (To process), linked to it.
    func addPerson(from card: ContactCardSummary) async {
        do {
            let data = try await APIClient.shared.data(API.createPerson(name: card.name, nickname: card.nickname))
            let person = try API.decode(PersonRef.self, from: data)
            await sync(person.id, contactId: card.id)
        } catch {
            lastError = error.localizedDescription
        }
        await reload()
    }

    /// Every linked person, once; a sync asked for while one runs runs again after it.
    func syncAll() async {
        guard canRead, Connection.shared.isConnected else { return }
        if isSyncing {
            again = true
            return
        }
        isSyncing = true
        defer { isSyncing = false }
        repeat {
            again = false
            do {
                people = try await APIClient.shared.people()
            } catch {
                lastError = error.localizedDescription
                return
            }
            var gone: Set<String> = []
            for person in people {
                guard let contactId = person.contactId else { continue }
                let seen = await sync(person.id, contactId: contactId)
                if !seen { gone.insert(person.id) }
            }
            missing = gone
            lastSynced = .now
        } while again
        if canRead, let seen = try? await bridge.summaries() { cards = seen }
    }

    /// One person with one card. False when the card cannot be read on this phone.
    @discardableResult
    private func sync(_ personId: String, contactId: String) async -> Bool {
        do {
            guard let card = try await bridge.read(contactId) else { return false }
            let data = try await APIClient.shared.data(API.syncContact(personId: personId, contactId: contactId,
                                                                        fields: card))
            let merged = try API.decode(ContactSyncResult.self, from: data).fields
            let changed = ContactRules.changes(card, merged)
            if !changed.isEmpty { try await bridge.write(contactId, merged, keys: changed) }
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
        return true
    }

    private func changed() {
        status = CNContactStore.authorizationStatus(for: .contacts)
        pending?.cancel()
        pending = Task {
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            await syncAll()
        }
    }
}

/// A card as the link screen lists it.
nonisolated struct ContactCardSummary: Hashable, Sendable, Identifiable {
    var id: String
    var name: String
    var nickname: String?
    var detail: String?
}

/// The Contacts side, off the main actor: only plain values cross back.
nonisolated final class ContactsBridge: @unchecked Sendable {
    private let store = CNContactStore()

    private static var keys: [CNKeyDescriptor] {
        [
            CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
            CNContactIdentifierKey as CNKeyDescriptor,
            CNContactNicknameKey as CNKeyDescriptor,
            CNContactPhoneNumbersKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor,
            CNContactPostalAddressesKey as CNKeyDescriptor,
            CNContactOrganizationNameKey as CNKeyDescriptor,
            CNContactJobTitleKey as CNKeyDescriptor,
            CNContactBirthdayKey as CNKeyDescriptor,
        ]
    }

    @concurrent func requestAccess() async throws -> Bool {
        try await store.requestAccess(for: .contacts)
    }

    @concurrent func summaries() async throws -> [ContactCardSummary] {
        var out: [ContactCardSummary] = []
        let request = CNContactFetchRequest(keysToFetch: Self.keys)
        request.sortOrder = .userDefault
        try store.enumerateContacts(with: request) { contact, _ in
            let name = CNContactFormatter.string(from: contact, style: .fullName)
                ?? (contact.organizationName.isEmpty ? nil : contact.organizationName)
            guard let name, !name.isEmpty else { return }
            let detail = contact.phoneNumbers.first?.value.stringValue
                ?? (contact.emailAddresses.first?.value).map { String($0) }
            out.append(ContactCardSummary(id: contact.identifier, name: name,
                                          nickname: contact.nickname.isEmpty ? nil : contact.nickname, detail: detail))
        }
        return out
    }

    /// The card as Anansi keeps it, or nil when this phone cannot see it.
    @concurrent func read(_ id: String) async throws -> ContactFields? {
        guard let contact = try? store.unifiedContact(withIdentifier: id, keysToFetch: Self.keys) else { return nil }
        return Self.fields(contact)
    }

    /// Writes the given fields of `fields` onto the card, leaving the rest as it is.
    @concurrent func write(_ id: String, _ fields: ContactFields, keys: [ContactFields.Key]) async throws {
        let contact = try store.unifiedContact(withIdentifier: id, keysToFetch: Self.keys)
        guard let card = contact.mutableCopy() as? CNMutableContact else { return }
        for key in keys {
            switch key {
            case .nickname: card.nickname = fields.nickname ?? ""
            case .organization: card.organizationName = fields.organization ?? ""
            case .jobTitle: card.jobTitle = fields.jobTitle ?? ""
            case .birthday:
                card.birthday = fields.birthday.map { DateComponents(year: $0.year, month: $0.month, day: $0.day) }
            case .phones:
                card.phoneNumbers = fields.phones.map {
                    CNLabeledValue(label: ContactLabels.raw($0.label), value: CNPhoneNumber(stringValue: $0.value))
                }
            case .emails:
                card.emailAddresses = fields.emails.map {
                    CNLabeledValue(label: ContactLabels.raw($0.label), value: $0.value as NSString)
                }
            case .addresses:
                card.postalAddresses = fields.addresses.map { a in
                    let address = CNMutablePostalAddress()
                    address.street = a.street ?? ""
                    address.city = a.city ?? ""
                    address.state = a.state ?? ""
                    address.postalCode = a.postalCode ?? ""
                    address.country = a.country ?? ""
                    return CNLabeledValue<CNPostalAddress>(label: ContactLabels.raw(a.label), value: address)
                }
            }
        }
        let save = CNSaveRequest()
        save.update(card)
        try store.execute(save)
    }

    private static func fields(_ c: CNContact) -> ContactFields {
        let text = { (s: String) -> String? in s.isEmpty ? nil : s }
        return ContactFields(
            nickname: text(c.nickname),
            phones: c.phoneNumbers.map { ContactLabeledValue(label: ContactLabels.word($0.label), value: $0.value.stringValue) },
            emails: c.emailAddresses.map { ContactLabeledValue(label: ContactLabels.word($0.label), value: String($0.value)) },
            addresses: c.postalAddresses.map {
                ContactAddress(label: ContactLabels.word($0.label), street: text($0.value.street), city: text($0.value.city),
                               state: text($0.value.state), postalCode: text($0.value.postalCode),
                               country: text($0.value.country))
            },
            organization: text(c.organizationName),
            jobTitle: text(c.jobTitle),
            birthday: c.birthday.flatMap { b in
                guard let month = b.month, let day = b.day else { return nil }
                return ContactBirthday(month: month, day: day, year: b.year)
            }
        )
    }
}
