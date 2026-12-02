import Foundation
@testable import AnansiFeature
import Testing

// The same cases as src/lib/contact.test.ts where the two compare cards.
struct CoreContactTests {
    @Test func comparesLikeTheServer() {
        let a = ContactFields(phones: [ContactLabeledValue(label: "mobile", value: "099 123")],
                              emails: [ContactLabeledValue(label: nil, value: "A@x.io")])
        let b = ContactFields(phones: [ContactLabeledValue(label: "home", value: "099123")],
                              emails: [ContactLabeledValue(label: "work", value: "a@x.io")])
        #expect(ContactRules.changes(a, b).isEmpty)
        #expect(ContactRules.phoneKey("+598 99-123 (456)") == "+59899123456")
        var c = b
        c.nickname = "Bo"
        c.birthday = ContactBirthday(month: 3, day: 4, year: nil)
        #expect(ContactRules.changes(b, c) == [.nickname, .birthday])
        var d = c
        d.nickname = "  Bo "
        #expect(ContactRules.changes(c, d).isEmpty)
    }

    @Test func labelsInWordsAndBack() {
        #expect(ContactLabels.word("_$!<Mobile>!$_") == "mobile")
        #expect(ContactLabels.word("_$!<Custom>!$_") == "custom")
        #expect(ContactLabels.word("Casa") == "Casa")
        #expect(ContactLabels.raw("mobile") == "_$!<Mobile>!$_")
        #expect(ContactLabels.raw("Home") == "_$!<Home>!$_")
        #expect(ContactLabels.raw("Casa") == "Casa")
        #expect(ContactLabels.raw(" ") == nil)
    }

    @Test func findsTheLikelyCard() {
        #expect(ContactRules.match(personName: "Sofía Tejerina", nickname: nil, contactName: "Sofia Tejerina",
                                   contactNickname: nil) == 3)
        #expect(ContactRules.match(personName: "Sofi", nickname: nil, contactName: "Sofía Tejerina",
                                   contactNickname: "Sofi") == 2)
        #expect(ContactRules.match(personName: "Ana López", nickname: nil, contactName: "Ana María", contactNickname: nil) == 1)
        #expect(ContactRules.match(personName: "Bea", nickname: nil, contactName: "Carlos", contactNickname: nil) == 0)
    }

    @Test func decodesTheServersAnswer() throws {
        let json = #"{"fields":{"nickname":"Bo","phones":[{"label":"mobile","value":"1"}],"emails":[],"addresses":[],"organization":null,"jobTitle":null,"birthday":{"month":5,"day":6,"year":null}},"syncedAt":"2026-12-02T10:00:00.000Z"}"#
        let result = try API.decode(ContactSyncResult.self, from: Data(json.utf8))
        #expect(result.fields.nickname == "Bo")
        #expect(result.fields.birthday == ContactBirthday(month: 5, day: 6, year: nil))
        let person = try API.decode(PersonRef.self, from: Data(#"{"id":"p1","name":"Bo","nickname":null,"emoji":null,"contactId":"C1"}"#.utf8))
        #expect(person.contactId == "C1")
    }
}
