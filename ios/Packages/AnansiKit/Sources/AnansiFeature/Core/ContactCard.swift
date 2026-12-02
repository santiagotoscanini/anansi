import Foundation

// A person's contact card as it syncs with the phone's Contacts. The server keeps it (`people.nickname`,
// `people.contact`, the "Birthday" important date) and merges it (`mergeContact` in src/lib/contact.ts): the phone
// sends a linked card as it is (`POST /api/v1/people/{id}/contact`) and writes back whatever the answer changes.
// The comparison here is the server's (`sameField`), so a card the server sends back unchanged is never rewritten.

nonisolated struct ContactLabeledValue: Codable, Hashable, Sendable {
    /// A label in words ("mobile", "home", "work") or the user's own; see `ContactLabels`.
    var label: String?
    var value: String
}

nonisolated struct ContactAddress: Codable, Hashable, Sendable {
    var label: String?
    var street: String?
    var city: String?
    var state: String?
    var postalCode: String?
    var country: String?
}

nonisolated struct ContactBirthday: Codable, Hashable, Sendable {
    var month: Int
    var day: Int
    var year: Int?
}

/// Everything that syncs: the nickname, phones, emails, addresses, company, job title and birthday.
nonisolated struct ContactFields: Codable, Hashable, Sendable {
    var nickname: String?
    var phones: [ContactLabeledValue] = []
    var emails: [ContactLabeledValue] = []
    var addresses: [ContactAddress] = []
    var organization: String?
    var jobTitle: String?
    var birthday: ContactBirthday?

    enum Key: String, CaseIterable, Sendable {
        case nickname, phones, emails, addresses, organization, jobTitle, birthday
    }
}

/// The server's answer to a sync: the card both sides hold now.
nonisolated struct ContactSyncResult: Codable, Hashable, Sendable {
    var fields: ContactFields
    var syncedAt: String?
}

nonisolated enum ContactRules {
    /// A phone number by its digits (and a leading +), as the server compares them.
    static func phoneKey(_ value: String) -> String {
        var out = ""
        for (i, ch) in value.enumerated() {
            if ch.isASCII, ch.isNumber { out.append(ch) } else if ch == "+", i == 0 { out.append(ch) }
        }
        return out
    }

    private static func blank(_ s: String?) -> String? {
        let t = s?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? nil : t
    }

    private static func lower(_ s: String?) -> String { blank(s)?.lowercased() ?? "" }

    /// The keys on which two cards differ, the way the server tells.
    static func changes(_ a: ContactFields, _ b: ContactFields) -> [ContactFields.Key] {
        ContactFields.Key.allCases.filter { !same($0, a, b) }
    }

    static func same(_ key: ContactFields.Key, _ a: ContactFields, _ b: ContactFields) -> Bool {
        switch key {
        case .nickname: return blank(a.nickname) == blank(b.nickname)
        case .organization: return blank(a.organization) == blank(b.organization)
        case .jobTitle: return blank(a.jobTitle) == blank(b.jobTitle)
        case .birthday:
            return a.birthday?.month == b.birthday?.month && a.birthday?.day == b.birthday?.day
                && a.birthday?.year == b.birthday?.year
        case .phones:
            return phoneKeys(a.phones) == phoneKeys(b.phones)
        case .emails:
            return emailKeys(a.emails) == emailKeys(b.emails)
        case .addresses:
            return addressKeys(a.addresses) == addressKeys(b.addresses)
        }
    }

    private static func phoneKeys(_ list: [ContactLabeledValue]) -> [String] {
        list.compactMap { blank($0.value) }.map(phoneKey)
    }

    private static func emailKeys(_ list: [ContactLabeledValue]) -> [String] {
        list.compactMap { blank($0.value)?.lowercased() }
    }

    private static func addressKeys(_ list: [ContactAddress]) -> [[String]] {
        list.map { [lower($0.street), lower($0.city), lower($0.state), lower($0.postalCode), lower($0.country)] }
            .filter { $0.contains { !$0.isEmpty } }
    }

    /// A name as it is compared: no case, no accents, single spaces.
    static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// How well a card's name fits a person: 3 the same name, 2 the nickname, 1 their first name, 0 not at all.
    static func match(personName: String, nickname: String?, contactName: String, contactNickname: String?) -> Int {
        let person = fold(personName)
        let contact = fold(contactName)
        guard !person.isEmpty, !contact.isEmpty else { return 0 }
        if person == contact { return 3 }
        let nicks = [nickname, contactNickname].compactMap { $0 }.map(fold).filter { !$0.isEmpty }
        if nicks.contains(where: { $0 == person || $0 == contact || contact.hasPrefix($0 + " ") }) { return 2 }
        if let first = person.split(separator: " ").first, contact.split(separator: " ").contains(first) { return 1 }
        return 0
    }
}

/// Contacts' own labels (`CNLabelHome` is the string `_$!<Home>!$_`) in the words Anansi keeps, and back.
nonisolated enum ContactLabels {
    private static let known: [(raw: String, word: String)] = [
        ("_$!<Mobile>!$_", "mobile"), ("iPhone", "iPhone"), ("_$!<Home>!$_", "home"), ("_$!<Work>!$_", "work"),
        ("_$!<Main>!$_", "main"), ("_$!<Other>!$_", "other"), ("_$!<HomeFAX>!$_", "home fax"),
        ("_$!<WorkFAX>!$_", "work fax"), ("_$!<OtherFAX>!$_", "other fax"), ("_$!<Pager>!$_", "pager"),
        ("_$!<School>!$_", "school"), ("iCloud", "iCloud"), ("_$!<AppleWatch>!$_", "Apple Watch"),
    ]

    /// The label as Anansi shows it.
    static func word(_ raw: String?) -> String? {
        guard let raw, !raw.isEmpty else { return nil }
        if let hit = known.first(where: { $0.raw == raw }) { return hit.word }
        if raw.hasPrefix("_$!<"), raw.hasSuffix(">!$_") {
            return String(raw.dropFirst(4).dropLast(4)).lowercased()
        }
        return raw
    }

    /// The label as Contacts stores it: one of its own when the word is, else the word itself.
    static func raw(_ word: String?) -> String? {
        guard let word = word?.trimmingCharacters(in: .whitespaces), !word.isEmpty else { return nil }
        if word.hasPrefix("_$!<") { return word }
        if let hit = known.first(where: { $0.word.lowercased() == word.lowercased() }) { return hit.raw }
        return word
    }
}
