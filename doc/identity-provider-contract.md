# Identity provider contract

Status: draft for review, 10 Dec 2026. Builds on `doc/registration.md` and the bridge importers on `feat/bridge-importers`.

This document defines how an external identity verification provider (passport, NID, face match, liveness) feeds VoteTorrent's registration system, for ECN's out-of-country voting. The provider establishes identity. VoteTorrent keeps everything else: registrant ids, the authority's decisions, device association and the vote.

## 1. Decisions this rests on

| # | Decision |
|---|---|
| D1 | A provider result never approves a registration by itself. Requests whose checks all pass and that match no existing registrant go to a "clean" queue that an officer approves in one batch signing; everything else is reviewed one by one. |
| D2 | The stable identity reference (`subjectRef`) is a keyed hash defined by ECN, under a key ECN holds. It does not depend on the provider, so a provider can be replaced without breaking duplicate detection. |
| D3 | The provider is never called when a ballot is cast. Face match and liveness run at registration, at every device change, and once per election before voting opens. Casting uses only the device's attested, biometric-locked key. |
| D4 | One active device per voter. A device change revokes the old device. A fresh provider assertion with the same `subjectRef` is valid evidence for the change. |
| D5 | Providers are pluggable. The interface is the signed assertion format below, not an API. The first implementation is Nepal-specific. |
| D6 | The voter's app submits the registration request with its own key (peer route). The provider is not a registration bridge and needs no access to the Election Network. |

## 2. Actors

- **Voter app**: VoteTorrent Voter. Hosts the provider's web app in an embedded web view, holds the device key, stages requests.
- **Provider**: a web application that verifies identity against NID, the passport authority and ECN, and signs assertions. Replaceable.
- **ECN reference service**: computes `subjectRef` from canonical identity input under ECN's key (in an HSM). The provider calls it; nobody else needs to.
- **Authority**: officers in the Authority app who decide requests, under the `vrg` scope.
- **Election Network**: the strand. Never sees provider data in the clear.

## 3. The identity reference (`subjectRef`)

```
subjectRef = base64url( HMAC-SHA256( K_ecn[authorityId], canonical(citizenship) ) )
canonical(citizenship) = "np-cit/1|" + issuingDistrictCode + "|" + normalizedCertificateNumber
```

- **Input is the citizenship certificate, on both routes.** Nepali passports carry the citizenship certificate number, and the NID record is linked to the citizenship record. Using the same input on the NID route and the passport route means one person gets one `subjectRef` whichever document they bring. Passport numbers are never used, because they change on renewal.
- **Normalization** (digits only, leading zeros stripped, district as its official code) is specified by ECN and versioned by the `np-cit/1` prefix. *To confirm with ECN / DoNIDCR: whether the certificate number is unique only within its issuing district, which is why the district is part of the input.*
- **Per-authority key.** `K_ecn` is derived per authority, so references from two authorities cannot be joined.
- **Who computes it.** The ECN reference service, given the canonical input over an authenticated channel from a registered provider. The provider never holds the key. Rotating the key needs a re-keying plan for existing registrants and is out of scope for version 1.
- **What it is not.** It is not a voter id. `Registrant.Id` stays VoteTorrent's random 32-byte id.

## 4. The provider assertion

A provider returns one assertion per successful verification session. It carries no document images, no biometric data and no scores.

```json
{
  "v": 1,
  "type": "vt-idv-assertion",
  "providerKeyId": "<VerificationProviderKey.Id>",
  "authorityId": "<Authority.Id>",
  "purpose": "register | reassociate | election-check",
  "electionId": "<Election.Id, only when purpose = election-check>",
  "subjectRef": "<section 3>",
  "binding": "<base64url(SHA-256(requesterKey || requestId || purpose))>",
  "route": "epassport-chip | passport-record | nid | assisted",
  "sources": 2,
  "checks": {
    "document": "pass", "chip": "pass", "record": "pass",
    "face": "pass", "match-agency": "pass", "liveness": "pass", "injection": "pass"
  },
  "claims": {
    "givenName": "...", "familyName": "...", "dateOfBirth": "YYYY-MM-DD",
    "citizenshipDistrict": "...", "citizenshipNumber": "...",
    "permanentDistrict": "..."
  },
  "issuedAt": "2026-12-10T10:00:00.000Z",
  "expiresAt": "2026-12-10T10:30:00.000Z",
  "alg": "ES256",
  "sig": "<signature over Digest of every other field, canonical JSON>"
}
```

- **`binding`** ties the assertion to one device key and one request. The app computes it before opening the web view and passes it to the provider as the session challenge. An assertion copied out of one session cannot be used from another device or for another request.
- **`checks`** holds pass/fail codes only, as with the verification checklist (no ratings, D-09). A failed check means no assertion: the provider shows the failure and offers the assisted route.
- **`claims`** are present only for `purpose = register`. Device changes and election checks need only `subjectRef`. Claims are the verified attributes the officer needs. They travel inside the sealed request (section 5), never in the clear on the strand.
- **Lifetime** is short (30 minutes by default) and covers only the time between the web view closing and the request being staged.
- **Signature** uses P-256 (`alg = ES256`), matching `SignatureValidP256`, so providers can sign from an HSM. `alg` allows a move to a hybrid P-256 + ML-DSA signature before 2030; see the technical plan, section 10.
- **`checks`** lists only the checks that ran on the route; a check that does not apply is omitted, never reported as `pass`. **`sources`** counts the independent references the face matched (chip photo, Passports record, NID record), so the authority can apply ECN's two-source policy without reading evidence.

## 5. Flows

### 5.1 Registration

1. The voter picks the network in the app and taps Register. The app creates the request id and the attested device key as it does today, computes `binding`, and opens the provider's URL in the web view with `binding`, `authorityId` and `purpose = register`.
2. The provider verifies identity (NID, passport or assisted route), gets `subjectRef` from the ECN service, and signs the assertion.
3. The provider page hands the assertion to the app through a narrow bridge that accepts only one object of type `vt-idv-assertion` from an allowlisted provider origin. Nothing else crosses the bridge.
4. The app builds `RegisterInit`: public tier from the claims the authority's policy makes public (for example district), private tier holding the whole assertion as a `PrivateDetail` named `idv.assertion`. It stages the request sealed to the authority's officers, signed with the device key. This is the existing peer route with a staging row, so the registration code path works.
5. Intake runs the checks in section 6 and sorts the request into the clean queue or the review queue.
6. An officer approves the clean queue in one batch signing (D1). `VerificationCid` on the decision is the digest of the assertion. Association follows as today.

### 5.2 Device change (lost or replaced phone)

1. The voter installs the app on the new phone, picks the network and chooses "I'm already registered".
2. The app opens the provider with `purpose = reassociate`. The provider runs face match and liveness, re-derives `subjectRef` and signs an assertion without claims.
3. The app submits an association request carrying the assertion.
4. If `subjectRef` matches exactly one approved registrant, the authority issues the challenge and, after attestation, approves with `MatchMethod = 'assertion'` and `RevokesDeviceKey` set to the old device key. This path can run under `ReassociationMode = 'automatic'`. No match, or more than one, goes to manual identity review as today.

This closes the current gap where a registration that arrived through a bridge has no registration code and always needs manual review.

### 5.3 Per-election check

1. When an election's enrollment window opens, the app prompts the voter to confirm their identity for that election.
2. The provider runs face match and liveness with `purpose = election-check` and the `electionId`.
3. The authority inserts the `ElectionRegistrant` row only if the assertion's `subjectRef` matches the registrant and `issuedAt` falls inside the window.
4. The window closes before voting opens, so the check's time is not tied to when the ballot is cast.

Required while VoteTorrent has no re-voting. Once a voter can cast a ballot that replaces an earlier one, this can become configurable per election.

The provider learns that a person confirmed for election E at time T. That shows intent to vote, not participation or choice. The provider's retention policy (section 8) must cover these records.

### 5.4 Casting a ballot

No provider call. The ballot's voter entry is signed with the associated device key, which unlocks only with the phone's own biometric check. A new biometric enrolled on the phone invalidates the key: `setInvalidatedByBiometricEnrollment` on Android, `.biometryCurrentSet` on iOS. *To confirm: the D-16 recovery key unlocks with the device passcode instead. It must never be able to sign a voter entry, or someone who knows the passcode could vote without the owner's biometric.*

## 6. Authority-side checks at intake

The engine opens the sealed payload and, for an `idv.assertion` detail, checks in this order. Any failure sends the request to the review queue with a closed error code, never an automatic rejection.

1. `sig` verifies under a `VerificationProviderKey` of this authority that is not revoked at `issuedAt`.
2. `authorityId` and `purpose` match the request.
3. `binding` equals the digest of the request's `RequesterKey`, its id and `purpose`.
4. `issuedAt` is no later than the request's `SubmittedAt`, which is no later than `expiresAt`.
5. Every `checks` value is `pass`, and the checks and `sources` meet the policy for the `route` (technical plan, section 5.6).
6. `subjectRef` matches no pending request and no approved, unexpired registrant of this authority (section 7.2).

A request that passes all six goes to the clean queue.

## 7. Changes to the code

### 7.1 Schema (`registration.qsql`, schema version 6)

- **New table `VerificationProviderKey`** (`Id`, `AuthorityId`, `Label`, `ProviderKey`, `Algorithm`, `RevokedAt`). Insert and revoke are `vrg`-signed and modelled on `RegistrationBridgeKey`, but with a revoke ceremony from the start.
- **`AssociationMatchMethod`**: add `'assertion'`.
- **Verification checklist**: a new vocabulary version adding `idv-document`, `idv-face` and `idv-liveness`, mapped from `checks`, so the decision's `VerificationCid` records what the provider vouched for.

### 7.2 Duplicate detection

`getLikelyDuplicateRequests` compares only pending requests. Add:

- a `'subject-ref'` match signal, and
- a comparison against approved registrants, not only pending requests.

The registrant's `subjectRef` sits in the sealed private tier, so officers added after a registration cannot read it. Two options:

- **(a)** an authority-local index table, not replicated, rebuilt by any officer who can open the old records; or
- **(b)** `subjectRef` in the clear in a `Registration` table. It cannot be reversed without ECN's key, but it is a stable pseudonym that replicates on the strand.

Recommendation: (a). Open item 3 below.

### 7.3 Election enrollment

Add `ElectionIdentityCheckPolicy(ElectionId, Required, WindowStart, WindowEnd)` next to `ElectionAttestationPolicy`. Whether the assertion check in 5.3 is a schema constraint or engine-side follows the existing pattern for sealed data: engine-side, because a constraint cannot read a sealed payload.

### 7.4 Voter app

- A web view host with an origin allowlist taken from a `vrg`-signed provider record (not built into the app, so the provider can be replaced without an app release).
- A bridge that accepts only a `vt-idv-assertion` object.
- `binding` computed before the web view opens.

### 7.5 Authority app

- Clean queue and review queue in the registration inbox.
- Batch approval of the clean queue (one signing over the batch, following `dac6ccbf`).
- Provider key management screens.

## 8. Privacy invariants

These are requirements to test against the data model and transaction flows, not only policy:

1. The provider and the ECN reference service never receive ballot data, vote timing or block membership.
2. `subjectRef`, claims and assertions never appear in `Registrant`, `RegistrantPublic`, `RegistrantSelective`, `Association` or the voter entry.
3. Nothing from the provider crosses the strand unsealed.
4. Provider logs hold `subjectRef`, purpose, time and result only, with a retention limit ECN sets. No images or biometric templates are kept after the session unless ECN's legal basis requires it.
5. No provider call happens between the close of election enrollment and the publication of results, except for device changes.

## 9. Open items

1. ECN / DoNIDCR: the normalization rules for citizenship certificate numbers, and whether the issuing district is needed for uniqueness.
2. The legal basis for the provider's face match against NID images, and for its retention period.
3. Where `subjectRef` lives for duplicate detection: authority-local index (recommended) or a clear pseudonym on the strand (7.2).
4. Whether the clean-queue batch approval should need more than one officer above some batch size.
5. How the assisted route (embassy or consular review) produces an assertion: a provider operator signs it after an in-person check, with `route = assisted`.
6. Re-voting: when it lands, revisit whether the per-election check (5.3) stays mandatory.
