import Contacts
import ContactsUI
import SwiftUI

/// Settings → Contacts: which cards Anansi may see, and which person each one is. A linked person's nickname,
/// phones, emails, addresses, company, job title and birthday stay in step both ways (`ContactsSync`).
struct ContactsView: View {
    @State private var sync = ContactsSync.shared
    @State private var isPickingAccess = false
    @State private var linking: PersonRef?
    @State private var search = ""

    var body: some View {
        Form {
            Section {
                switch sync.status {
                case .notDetermined:
                    Button("Allow access to contacts") { Task { await sync.requestAccess() } }
                case .denied, .restricted:
                    Text("Anansi can't see your contacts. Allow it in the Settings app under Anansi → Contacts.")
                        .foregroundStyle(AN.ink3)
                    Button("Open Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                case .limited:
                    LabeledContent("Shared with Anansi", value: "\(sync.cards.count)")
                    Button("Choose contacts") { isPickingAccess = true }
                case .authorized:
                    LabeledContent("Shared with Anansi", value: "All contacts")
                @unknown default:
                    EmptyView()
                }
                if sync.canRead {
                    LabeledContent("Last synced") {
                        if sync.isSyncing {
                            ProgressView()
                        } else if let last = sync.lastSynced {
                            Text(last, style: .relative)
                        } else {
                            Text("Not yet")
                        }
                    }
                    Button("Sync now") { Task { await sync.syncAll() } }.disabled(sync.isSyncing)
                }
                if let error = sync.lastError {
                    Text(error).font(AN.text(.footnote)).foregroundStyle(AN.rust)
                }
            } header: {
                Eyebrow(text: "Access")
            } footer: {
                Text("Only the contacts you choose are shared with Anansi, and only the ones linked to a person sync. When both sides change the same field, Anansi's wins.")
            }
            .anansiRow()

            if sync.canRead {
                Section {
                    ForEach(filtered) { person in
                        PersonContactRow(person: person, card: sync.card(person.contactId),
                                         isMissing: sync.missing.contains(person.id)) {
                            linking = person
                        } unlink: {
                            Task { await sync.unlink(person) }
                        }
                    }
                } header: {
                    Eyebrow(text: "People")
                } footer: {
                    Text("Linked people keep their nickname, phones, emails, addresses, company and birthday in step with their card.")
                }
                .anansiRow()

                if !sync.unlinkedCards.isEmpty {
                    Section {
                        ForEach(sync.unlinkedCards) { card in
                            HStack {
                                CardLabel(card: card)
                                Spacer()
                                Button("Add") { Task { await sync.addPerson(from: card) } }
                                    .buttonStyle(.borderless)
                            }
                        }
                    } header: {
                        Eyebrow(text: "Not in Anansi")
                    } footer: {
                        Text("Add one as a new person (To process), linked to the card.")
                    }
                    .anansiRow()
                }
            }
        }
        .anansiList()
        .navigationTitle("Contacts")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "People")
        .contactAccessPicker(isPresented: $isPickingAccess) { @Sendable _ in
            Task { @MainActor in await ContactsSync.shared.reload() }
        }
        .sheet(item: $linking) { person in
            CardPicker(person: person)
        }
        .task {
            await sync.reload()
            await sync.syncAll()
        }
        .refreshable { await sync.syncAll() }
    }

    private var filtered: [PersonRef] {
        let query = ContactRules.fold(search)
        guard !query.isEmpty else { return sync.people }
        return sync.people.filter {
            ContactRules.fold($0.name).contains(query) || ContactRules.fold($0.nickname ?? "").contains(query)
        }
    }
}

private struct CardLabel: View {
    let card: ContactCardSummary

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(card.name).foregroundStyle(AN.ink)
            if let detail = card.detail {
                Text(detail).font(AN.ui(.caption)).foregroundStyle(AN.ink3)
            }
        }
    }
}

private struct PersonContactRow: View {
    let person: PersonRef
    let card: ContactCardSummary?
    let isMissing: Bool
    let link: () -> Void
    let unlink: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if let glyph = person.glyph { Text(glyph) }
                    Text(person.name).foregroundStyle(AN.ink)
                    if let nickname = person.nickname, !nickname.isEmpty {
                        Text(nickname).foregroundStyle(AN.ink3)
                    }
                }
                if person.contactId != nil {
                    if let card {
                        Label(card.name, systemImage: "link").font(AN.ui(.caption)).foregroundStyle(AN.moss)
                    } else {
                        Text("Its card isn't shared with Anansi on this phone")
                            .font(AN.ui(.caption)).foregroundStyle(AN.ink3)
                    }
                }
            }
            Spacer()
            if person.contactId == nil {
                Button("Link", action: link).buttonStyle(.borderless)
            } else {
                Menu {
                    Button("Link another card", action: link)
                    Button("Stop syncing", role: .destructive, action: unlink)
                } label: {
                    Image(systemName: "ellipsis.circle").foregroundStyle(AN.ink3)
                }
            }
        }
    }
}

/// The cards that might be this person, best match first.
private struct CardPicker: View {
    let person: PersonRef
    @State private var sync = ContactsSync.shared
    @State private var search = ""
    @State private var isWorking = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                ForEach(cards) { card in
                    Button {
                        isWorking = true
                        Task {
                            await sync.link(person, to: card)
                            dismiss()
                        }
                    } label: {
                        CardLabel(card: card)
                    }
                    .disabled(isWorking)
                }
                .anansiRow()
            }
            .anansiList()
            .overlay {
                if cards.isEmpty {
                    ContentUnavailableView("No contacts to link", systemImage: "person.crop.circle.badge.questionmark",
                                           description: Text("Share more contacts with Anansi, or the card is already linked to someone."))
                }
            }
            .searchable(text: $search)
            .navigationTitle(person.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
        }
    }

    private var cards: [ContactCardSummary] {
        let all = sync.suggestions(for: person)
        let query = ContactRules.fold(search)
        guard !query.isEmpty else { return all }
        return all.filter { ContactRules.fold($0.name).contains(query) || ContactRules.fold($0.nickname ?? "").contains(query) }
    }
}
