# Registration and identity verification system: technical plan

Status: draft for review, 11 Dec 2026. Companion to `doc/identity-provider-contract.md`, which defines what this system hands to VoteTorrent. This document defines how the system establishes identity in the first place.

Scope: remote registration of Nepali citizens living abroad for ECN's out-of-country voting, using a passport (electronic or machine-readable), the National ID (NID) or both, with face matching, liveness and injection detection on ordinary phones, including low-end ones.

Conventions: **must** is a requirement of this plan; **should** is a strong recommendation; *To confirm* marks a fact we have not verified with the agency concerned. Facts about standards and Nepal's documents are sourced in section 17.

---

## 1. Summary of the design

1. **Two halves.** The registration *web app* (forms, consent, workflow, status) stays a replaceable web application shown in the voter app's web view, as decided. Everything that touches the camera, the NFC chip or device keys moves into a **native Trusted Capture Module** inside the VoteTorrent Voter app. A browser cannot read a passport chip, cannot prove that frames came from a real camera, and runs machine-learning models slowly in an Android web view. Section 4 explains why.
2. **The phone captures; the server decides.** The phone does capture, quality guidance and a first liveness screen. Every decision that matters (presentation attack detection, injection detection, face matching, document authenticity) is made server-side on encrypted evidence. That is how "advanced" checks run on low-end phones, and it is the only safe arrangement: the attacker controls the phone.
3. **Three document routes, one outcome.** The e-passport chip route is the strongest. The machine-readable passport (MRP, no chip) route relies on the Department of Passports' records. The NID route relies on DoNIDCR's records. All three end in the same signed assertion and the same `subjectRef` (citizenship certificate based), so a person who switches documents is still one person.
4. **Biometric references stay where they are.** We do not collect NID's or the passport department's face images or embeddings. We supply a **matcher appliance**: open-source, reproducibly built software that the agency runs in its own data centre against its own images. It answers one question, "is this probe the person on record N?", with a signed yes or no. Exporting an embeddings database is rejected because face embeddings can be turned back into faces (section 7.3).
5. **Layered attack detection, independently tested.** Presentation attack detection (PAD) is tested to ISO/IEC 30107-3. Injection attack detection (IAD) is tested to CEN/TS 18099, which covers virtual cameras, emulators, hooking and deepfake streams that 30107-3 leaves out of scope. Face matching accuracy and demographic bias are tested on a Nepali population, not taken from vendor claims.
6. **Post-quantum now where it matters.** Identity and biometric data stay sensitive for decades, so "harvest now, decrypt later" is a real threat. Transport and application-layer encryption use hybrid ML-KEM from day one. Signatures carry an algorithm identifier and move to hybrid ML-DSA before 2030 (section 10).

---

## 2. Requirements

### 2.1 Functional

| ID | Requirement |
|---|---|
| F1 | Register a citizen abroad using an e-passport, an MRP, an NID, or a combination. |
| F2 | Verify that the person holding the phone is the person on the document or record (1:1 face match with liveness). |
| F3 | Verify the document is genuine and current: chip signature for e-passports, authoritative records for MRPs and NID. |
| F4 | Derive the ECN-keyed `subjectRef` from the citizenship certificate (contract, section 3). |
| F5 | Detect a person registering twice, including with different documents. |
| F6 | Re-verify the same person for a device change and for the per-election check, without new document capture where possible. |
| F7 | Offer an assisted route at missions (embassies, consulates) for people the remote routes cannot serve. |
| F8 | Give the voter a clear reason and a next step on every failure; support appeal. |

### 2.2 Non-functional

| ID | Requirement |
|---|---|
| N1 | Works on Android 8+ phones with 2 GB RAM and on iPhones supported by current iOS; works on slow mobile data (target: full session under 3 MB upload). |
| N2 | No raw biometric data or document images reach VoteTorrent, the strand, the web app's JavaScript or the provider's general logs. |
| N3 | Availability during registration peaks, and graceful behaviour when NID or passport systems are down (NID had a multi-week authentication outage in 2026). |
| N4 | Every decision reproducible from retained evidence hashes and signed check results, for audit and appeal. |
| N5 | Provider replaceable without an app release (contract D5). |
| N6 | Compliant with the Individual Privacy Act 2075 and its Regulation 2077 (biometrics are protected personal information), and with ECN's legal basis for processing. |

### 2.3 Assurance target

Map the remote routes to **NIST SP 800-63A-4 IAL2** and **ETSI TS 119 461 v2 "Extended"** as reference points. ECN can adopt them or set its own; what matters is that the bar is written down before vendors are chosen and labs are booked.

---

## 3. Architecture

```
 Voter's phone                                   Provider (ECN-controlled hosting)                 Agencies
 ┌──────────────────────────────┐               ┌────────────────────────────────────┐            ┌──────────────────────┐
 │ VoteTorrent Voter app        │               │ Registration web app (UI only)     │            │ DoNIDCR              │
 │ ┌──────────────────────────┐ │  HTTPS        │ Session service                    │  mTLS +    │  record API          │
 │ │ Web view: registration   │◄┼──────────────►│ Evidence intake (decrypt in HSM)   │  hybrid    │  Matcher appliance ◄─┼─ NID images
 │ │ web app (replaceable)    │ │               │ Document verifier (chip PA, MRZ)   │  PQ        ├──────────────────────┤
 │ └────────────┬─────────────┘ │               │ PAD / IAD engine                   │◄──────────►│ Dept. of Passports   │
 │   narrow bridge (capture     │               │ Match broker (talks to appliances) │            │  record API          │
 │   requests and status only)  │               │ Decision engine + assertion signer │            │  Matcher appliance ◄─┼─ passport photos
 │ ┌────────────▼─────────────┐ │  encrypted    │ Case management (officers)         │            ├──────────────────────┤
 │ │ Trusted Capture Module   │─┼──evidence────►│ Audit log (append-only, hashed)    │            │ ECN                  │
 │ │ camera · NFC · MRZ OCR · │ │  (HPKE hybrid)└──────────────┬─────────────────────┘            │  subjectRef service  │
 │ │ quality · liveness UI ·  │ │                              │ subjectRef request                 │  (HSM)               │
 │ │ device attestation       │ │                              └───────────────────────────────────►│  voter roll API      │
 │ └──────────────────────────┘ │                                                                   └──────────────────────┘
 │ Device key, VoteTorrent      │──── signed registration request (contract §5) ────► Election Network (strand)
 └──────────────────────────────┘
```

### 3.1 Components

| Component | Runs where | Responsibility | Replaceable? |
|---|---|---|---|
| Registration web app | Provider servers, shown in web view | Steps, forms, consent, status, help, language | Yes, freely |
| Trusted Capture Module (TCM) | Native, inside the Voter app | Camera capture, NFC chip read, MRZ OCR, on-device quality and first-pass liveness, challenge display, device attestation, evidence encryption | Versioned with the app; open source |
| Session service | Provider | Creates sessions, binds them to the contract's `binding`, issues challenges and nonces | Provider's |
| Evidence intake | Provider | Decrypts evidence inside an HSM-backed enclave, checks signatures and freshness | Provider's |
| Document verifier | Provider | e-passport passive/active/chip authentication, MRZ checks, data-page image checks | Provider's |
| PAD / IAD engine | Provider | Authoritative liveness, deepfake and injection decisions | Provider's; certified |
| Match broker | Provider | Sends probes to the agency appliances, receives signed results | Provider's |
| Matcher appliance | NID, Passports (and ECN if it holds images) | 1:1 verification (and restricted 1:N search) against the agency's own gallery | Ours, open source, agency-operated |
| subjectRef service | ECN | Keyed hash of canonical citizenship input (contract, section 3) | ECN's |
| Decision engine | Provider | Applies ECN's policy to check results, signs the assertion | Provider's |
| Case management | Provider | Officer review queue for failed sessions, exceptions and appeals | Provider's |

### 3.2 The bridge between web app and Trusted Capture Module

The web view must never hold images, chip data or templates. The bridge is open only to the allowlisted provider origin and exposes only:

| Call | Purpose | Returns to JavaScript |
|---|---|---|
| `capabilities()` | NFC present, camera properties, attestation available, app version | Flags only |
| `captureDocument(sessionId, kind)` | MRZ scan, then chip read or data-page capture | `{ status, evidenceId, mrzSummary? }` where `mrzSummary` is document type and expiry only |
| `captureFace(sessionId, challengeToken)` | Guided face capture with the server's challenge | `{ status, evidenceId, qualityHints[] }` |
| `cancel(sessionId)` | Stop and wipe | — |
| `handoff(assertion)` | Pass the finished `vt-idv-assertion` to the app (contract, 5.1 step 3) | `{ status }` |

Evidence goes straight from the TCM to the provider's evidence intake, encrypted to the intake key. The web app refers to it by `evidenceId`. The origin allowlist comes from the `vrg`-signed provider record (contract, 7.4).

---

## 4. Why capture cannot be browser-only

The original idea was a pure web registration system inside a web view. For the parts that do not touch sensors, that stands. For capture, a browser falls short in four ways:

1. **No chip reading.** Web NFC handles only NDEF tags. Low-level ISO-DEP, which passport chips use, is out of its scope, it is unsupported in Android WebView, and iOS has no Web NFC at all. The strongest document check is unavailable to a web page.
2. **No camera provenance.** `getUserMedia` returns whatever the operating system calls a camera. Virtual-camera software, browser extensions, emulators and DevTools can feed it a prepared or deepfake stream, and the page cannot tell. Native code can at least check the camera stack, detect hooking frameworks and emulators, and sign frames with an attested key.
3. **Weak device evidence.** A web page cannot obtain Android Key Attestation or Apple App Attest. VoteTorrent already uses both (`packages/attestation-native`).
4. **Performance on low-end Android.** Android WebView cannot be cross-origin isolated, so it has no `SharedArrayBuffer` and no multithreaded WebAssembly. On-device models run much slower than native.

**Consequence for "biometric verification in the browser".** A browser-only channel (for example a laptop at home) should not be offered for unsupervised remote registration: injection resistance cannot reach the target there. A browser channel is acceptable only **supervised**, at a mission kiosk with a fixed, managed camera (route D, section 5.5), where staff presence and a locked-down device replace the native module's guarantees.

---

## 5. Identity routes

Each route ends with the same three facts: a verified identity record, a verified face match against an authoritative reference, and the citizenship input for `subjectRef`.

**The biometric companion is mandatory.** Whatever the document route, the session **must** include a 1:1 face match with liveness and injection detection against at least one authoritative reference. A document check never approves on its own. Even an NFC-read e-passport needs it: the chip carries the holder's photo (DG2), and that photo is the reference the live face must match.

### 5.1 What exists in the field

| Document | Issued | Chip | Notes |
|---|---|---|---|
| Handwritten passport | Until 2010 | No | Invalid since 24 Nov 2015. Not accepted. |
| MRP | Dec 2010 – 2021 | No | 10-year validity, 5 years for minors, so valid MRPs exist until about 2031. Printed photo. Machine-readable zone (MRZ) on the data page. |
| E-passport, first generation (IDEMIA) | Nov 2021 – 2026 | Yes | Polycarbonate data page; chip holds face photo and fingerprints. Nepal joined the ICAO PKD on issuing it. |
| E-passport, second generation (Veridos) | From Jul 2026 | Yes | New supplier. *To confirm:* whether a new Country Signing CA (CSCA) certificate or new chip profile came with it. |
| NID card | From 2018 | Yes | Chip holds photo, fingerprint and signature; read by government terminals. About 20 million people enrolled, far fewer cards printed. Card possession is not required; the NIN and the record are what matter. |
| Citizenship certificate | — | No | The root identity document. Its number is printed in Nepali passports. |

### 5.2 Route A: e-passport chip (strongest)

1. **MRZ capture.** The TCM reads the MRZ with on-device OCR and validates its check digits. The MRZ gives the key to open the chip.
2. **Chip session.** Basic Access Control (BAC) or PACE, whichever the chip supports; prefer PACE. *To confirm with the Department of Passports:* which protocols each generation supports.
3. **Read** EF.COM, EF.SOD, DG1 (MRZ data), DG2 (face image), DG14 (chip authentication keys) and DG15 (active authentication key), if present. DG3 (fingerprints) is protected by Extended Access Control and is not readable without the issuing state's authorization; we do not attempt it.
4. **Anti-cloning, verified by the server, not the phone.** The phone is untrusted, so a check it merely reports proves nothing. Passive authentication alone is not enough either: a copy of a chip's data (for example from a hotel or agent's passport scan) passes it.
   - **Active Authentication (DG15):** the server sends the challenge; the chip signs it with the key whose public half is in the signed DG15; the server verifies the signature. This works through an untrusted phone.
   - **Chip Authentication only (DG14):** the server acts as the inspection terminal and the phone relays APDUs unchanged, so the session keys are agreed between chip and server. This costs a few round trips on a mobile network.
   - **Neither available:** cloning is not ruled out. A copied chip still passes passive authentication and still carries the real holder's photo, so the face match against DG2 stops a stranger, but not a lookalike or relative holding the copy. The route **must** add a second source (an agency record and appliance match) for automatic approval; without one it goes to review. The assertion reports `chip` (passive authentication) and `anti-clone` (Active or Chip Authentication, verified by the server) as separate checks, and omits `anti-clone` when neither is available.
5. **Send** the raw SOD, data groups and authentication transcript to the provider as encrypted evidence.
6. **Server-side passive authentication.** Verify the SOD signature to the Document Signer certificate and on to Nepal's CSCA, using the ICAO PKD master list plus CSCA certificates obtained directly from the Department of Passports (both generations). Check document signer revocation lists. Check that data-group hashes match the SOD.
7. **Consistency.** DG1 must equal the OCR'd MRZ. Expiry and document status are checked against the Department of Passports' records where available (lost and stolen documents).
8. **Face (mandatory).** Compare the live capture with DG2 on the provider's matcher (the chip image is the reference here, so no agency appliance is needed), **and** with the Department of Passports' or NID's enrolment photo through the appliance where available. Two references catch a genuine passport presented by a lookalike more reliably than one.
9. **Citizenship input.** From the data page's citizenship number field, cross-checked against the Department of Passports' record.

Device support: iOS needs the NFC passport entitlement and the ICAO application identifier in the app's configuration. Many low-end Android phones have no NFC. Without NFC, an e-passport holder falls back to route B, using the data page as if it were an MRP.

### 5.3 Route B: machine-readable passport (no chip), or e-passport without NFC

A photograph of a data page cannot prove the page is genuine: security features such as holograms, ultraviolet ink and intaglio printing are hard to judge reliably on a phone camera. Authenticity therefore has to come from the **issuing authority's records**.

1. **MRZ OCR** with check digits, plus a short video of the data page tilted under light. The video is used for screen and print-replay detection and for an image comparison (photo, layout, fonts) against Department of Passports templates. It is a supporting signal only, never a pass by itself.
2. **Record check.** Query the Department of Passports with passport number, date of birth and expiry. Expect back: record exists, document status (valid, cancelled, reported lost), and the citizenship number on record. *To confirm:* that the department can offer such an API, and what it returns.
3. **Face.** 1:1 match through the **Department of Passports' matcher appliance** against the photo captured at passport enrolment (missions have taken live enrolment since at least 2016), and through the **NID appliance** if the person has an NIN. The printed photo on the data page is compared too, but only as a supporting signal.
4. **Citizenship input** from the department's record, not from OCR alone.

If the Department of Passports cannot provide a record and face API, route B cannot reach the assurance target on its own. It then needs an NID match (route C) or the assisted route (D).

### 5.4 Route C: National ID

1. The voter enters NIN and date of birth; optionally captures the NID card (front and back) as a supporting signal.
2. **Record check** with DoNIDCR: record exists and is active; citizenship number on record. Nepal has linked citizenship and NID records, which is what makes the shared `subjectRef` input possible.
3. **Face** through the **NID matcher appliance** against the NID enrolment photo.
4. *Explore with DoNIDCR:* whether the NID card's chip can be read by a phone, and with what access keys. If its data is signed like a passport's, it would give an offline-verifiable route similar to A. Do not plan on it until DoNIDCR confirms.

### 5.5 Route D: assisted at a mission

For people without a supported phone, with repeated face-match failures, or with documents the remote routes cannot verify:

- A kiosk at the embassy or consulate: managed device, fixed camera, desktop passport reader (chip and MRZ), staff-operated.
- The same server pipeline and the same appliances. The kiosk's device key is registered as an assisted-capture device.
- A named officer co-signs the session. The assertion carries `route = assisted` and the officer's id in the provider's audit record.
- This is also where the browser channel is acceptable (section 4), because the camera and device are controlled.

### 5.6 Combining routes

The results below are where the **authority** sends an assertion. Only sessions whose checks all passed produce one; a session falls short of the clean queue only on policy (sources, available references), never on a failed check.

ECN's policy can require two independent sources (for example, chip plus NID record) for full automatic approval, and send single-source registrations to review. Every row assumes the mandatory biometric companion passed: `face` against at least one reference, `liveness` and `injection`. Without those there is no clean queue on any route. Suggested default:

| Evidence available | Result |
|---|---|
| Route A: `chip` and `anti-clone` pass, face matches DG2, **and** an appliance match (Passports or NID) passes | Clean queue |
| Route A: `chip` and `anti-clone` pass, face matches DG2, no appliance reference available | Clean queue if ECN accepts the chip as sufficient (question 4); otherwise review |
| Route A: `chip` passes but no `anti-clone` (chip has neither AA nor CA) | Clean queue only with an appliance match (`sources` ≥ 2); otherwise review. Never chip-only. |
| Route B or C alone passes | Clean queue only with both record check and appliance match; otherwise review |
| Any check fails, or signals conflict | No assertion. The provider tells the voter which check failed and what to do next, handles it in its case management (including appeal, F8), and offers the assisted route |

---

## 6. Face capture, liveness and injection detection

### 6.1 Threats in scope

| Attack | Example | Primary defence | Standard |
|---|---|---|---|
| Print or photo | Printed photo, photo on a phone screen | Passive PAD, challenge response | ISO/IEC 30107-3 |
| Replay | Video of the victim on a screen | Passive PAD, unpredictable challenge | 30107-3 |
| Mask | Paper, silicone or 3D-printed mask | PAD (depth, texture, motion) | 30107-3 |
| Virtual camera / stream injection | OBS-style virtual camera, hooked camera API, emulator | Device attestation, hooking and emulator detection, frame signing, challenge binding | CEN/TS 18099 |
| Deepfake injection | Real-time face swap or reenactment into an injected stream | IAD plus deepfake detection plus challenge | CEN/TS 18099 |
| API or evidence tampering | Altering evidence after capture, replaying old evidence | Signed, nonce-bound, encrypted evidence; server checks | 18099 (method defence) |
| Morphed reference | A document photo morphed from two people | Differential morph detection: live capture versus document photo | Research-grade; evaluate |
| Lookalike with stolen document | Relative or broker with the victim's passport | Matching against two references, tight thresholds, aging policy | ISO/IEC 19795 performance testing |
| Coercion / registration farms | One person or broker registering many people on one or a few phones | Per-device and per-network velocity limits, device attestation ids, officer review | Operational |

### 6.2 Capture protocol

1. **Session.** The server issues a challenge token: a random nonce, a capture deadline (about 60 seconds), and a randomized active challenge (section 6.3).
2. **Device evidence.** The TCM generates a per-session capture key in StrongBox or the Secure Enclave and obtains Android Key Attestation (and a Play Integrity verdict) or an App Attest assertion over `hash(nonce)`.
3. **Capture.** A short front-camera burst, about 2 to 3 seconds at 480p to 720p, plus sensor and camera metadata (camera id, exposure and focus changes, frame timestamps, gyroscope and accelerometer traces). The TCM drives the challenge on screen while recording.
4. **On-device checks** (fast, advisory): face detection and landmarks, OFIQ quality components for guidance (ISO/IEC 29794-5), and a light passive PAD model to stop obvious screens and prints early and give feedback. These never decide.
5. **Sealing.** Frames and metadata are hashed in order, the hash chain is signed by the capture key, and the bundle is encrypted to the evidence intake key (HPKE, hybrid, section 10).
6. **Server decision.** PAD ensemble, IAD signals, challenge verification, deepfake detection, then the match.

Upload size target: 300 to 800 KB for the face bundle (JPEG or HEVC key frames, not raw video), and under 100 KB for chip data. This fits N1.

### 6.3 Active challenge choice

Passive PAD alone is weakest against injection, because an injected stream can be built to look like a real face. A randomized challenge that the stream must react to in real time raises the attacker's cost. Options:

| Challenge | Low-end phone friendly | Accessibility | Injection resistance | Notes |
|---|---|---|---|---|
| Screen-colour illumination sequence (reflections on the face) | Yes, uses the screen | Good (no movement needed) | High | **Patented by at least one vendor.** Needs a freedom-to-operate review before we build our own. |
| Random head-pose sequence (turn left, up, …) | Yes | Moderate (neck mobility, vision) | Medium | Real-time reenactment tools can follow simple poses. |
| Distance change (move phone closer, then away) | Yes | Good | Medium to high | Perspective distortion is hard to fake consistently. |
| Blink / smile | Yes | Moderate | Low | Commodity deepfakes reproduce these. Not sufficient alone. |

Recommendation: distance change plus a short random pose step by default, with illumination added if the freedom-to-operate review clears it or if we license a certified product that includes it. Always combine with passive PAD.

### 6.4 Build, buy or combine

Building certified PAD and IAD from scratch is a multi-year research effort, and open-source anti-spoofing models (for example MiniFASNet-class models) are useful for on-device feedback but not at the level a national election needs. The realistic options:

- **License** a liveness and matching engine that already holds ISO/IEC 30107-3 (Level 2 or higher PAI species) and CEN/TS 18099 High results from an accredited lab, deployable **on ECN-controlled infrastructure** (no vendor cloud, no data leaving ECN's control). Keep the vendor behind our own interfaces so it is replaceable.
- **Build** the parts that carry sovereignty and integrity: the TCM, evidence format and signing, document verification (ICAO 9303 is open), the match broker, the appliance wrapper, the decision engine, audit.
- **Then** run our own lab evaluation of the complete system, not only the vendor component (section 11).

### 6.5 Accessibility and fairness

- Low light, glasses, head coverings, beards, older faces and darker skin tones must be in the bona fide test set, drawn from the Nepali population.
- Pose-free alternatives for people who cannot move as instructed.
- Failure messages that say what to change ("more light", "remove glasses"), a limited number of retries (rate limits also block hill-climbing attacks), then the assisted route.

---

## 7. Face matching with agency references

### 7.1 Two kinds of match

| Match | Reference | Where it runs |
|---|---|---|
| Live versus chip photo (DG2) | Comes with the evidence | Provider's matcher |
| Live versus agency enrolment photo | NID or Department of Passports gallery | Matcher appliance inside the agency |

### 7.2 The matcher appliance

What you proposed, refined: we give the agency a program, the agency runs it on its own images, and the images and templates never leave the agency.

- **Packaging.** A sealed virtual machine or container image, open source, built reproducibly so the agency (or an auditor) can check the binary matches the published source. Signed releases.
- **Enrolment.** Runs inside the agency against its own image store and builds a template gallery locally, encrypted at rest under an agency-held key. Re-enrolment when the model version changes, also local.
- **Interface** (mTLS from the provider's match broker only, plus hybrid-PQ application-layer encryption):
  - `verify(recordRef, probe, sessionId)` returns `{ match: true|false, modelVersion, qualityOk, signedAt, sig }`. **No score.**
  - `search(probe, sessionId)` (1:N, optional, for duplicate detection where policy allows) returns only `{ hit: true|false, recordRef? }` under stricter controls, for example two-person authorization or a separate quota.
- **Probe.** An aligned face crop encrypted to the appliance's key (HPKE), not a template. Sending a crop lets the appliance compute the probe template with exactly the same model version as its gallery. Probes are deleted after the call.
- **Controls.** Per-record and per-session rate limits; an append-only, signed call log the agency keeps and ECN's auditors can inspect; alerting on unusual patterns (many probes against one record, many records from one session).
- **Hardware.** CPU inference is enough for 1:1; 1:N over tens of millions of templates needs indexing and more memory. Size it with the agency once 1:N is decided.
- **Licensing.** The face recognition model's licence must allow government production use. Many open models are trained on datasets licensed for non-commercial research only; check that before choosing.

### 7.3 Options we considered for NID matching

| Option | Images leave the agency? | Templates leave the agency? | Risks | Verdict |
|---|---|---|---|---|
| Agency runs its own 1:1 verification API (from its ABIS vendor) | No | No | Depends on vendor features and licence; score exposure if the API returns scores | **Good** if it exists and returns decisions without scores |
| **Our matcher appliance inside the agency** | No | No | Operational burden on the agency; model licensing | **Recommended** |
| Agency exports an embeddings database to ECN or the provider | No | **Yes** | Embeddings can be inverted into recognisable faces, even from partial leaks; a breach is a national biometric breach; locks everyone to one model version | **Rejected** |
| "Protected" templates (transformations, BioHashing) exported | No | Yes, transformed | Published attacks reconstruct faces from several protection schemes | Rejected for export; acceptable only inside the appliance as defence in depth |
| Fully homomorphic encrypted matching | No | Encrypted | Heavy compute; leaked scores, or even yes/no results with enough queries, can still reconstruct templates | Research option for later; rate limits still required |

The last row is why the appliance returns no score and limits queries: recent work shows that, with enough injected probes, even a yes/no answer leaks enough to reconstruct a template. Rate limiting and anomaly detection are part of the security design, not operational niceties.

### 7.4 Thresholds, aging and bias

- **Calibrate thresholds on Nepali data.** NIST's demographic studies show false match and false non-match rates differ across demographic groups for most algorithms, and the effect depends on the algorithm. Vendor thresholds set on other populations are not acceptable. Calibrate with ECN, DoNIDCR and the Department of Passports under a written legal basis, on a held-out evaluation set.
- **Target operating point.** Set by ECN. A starting proposal for 1:1 verification: false match rate at most 1 in 10,000 against the agency reference, with false non-match reported per age band and sex; route failures to review rather than lowering thresholds.
- **Aging.** MRP enrolment photos can be about 10 years old at registration time. Measure false non-match by photo age and prefer the most recent reference (NID photos are newer for most people).
- **Quality gate.** Reject probes below the quality bar (OFIQ unified score) before matching, so that poor captures do not become false rejections.

---

## 8. Duplicate detection

1. **Primary: `subjectRef`.** Same citizenship certificate, same reference, whatever document is used (contract, section 3).
2. **Secondary: 1:N face search** inside an appliance, for cases where the citizenship number could be wrong or forged, and to detect one face behind several identities. Only if ECN's legal basis allows; run as a scheduled batch on new registrations, not in the voter's session, with officer review of every hit.
3. **Device and network signals.** Many registrations from one attested device or one network in a short time go to review (registration farms, brokers).

---

## 9. Re-verification (device change and per-election check)

The contract requires face and liveness at a device change and once per election, without another document capture. The reference to compare against is the open decision:

| Option | What is stored | Pros | Cons |
|---|---|---|---|
| **R1. Re-query the agency appliance** (NID or Passports) | Nothing new | No biometric retention by the provider | Needs agency availability during the election window; does not work for voters whose only reference was the chip photo |
| **R2. Keep an encrypted template from registration** | One template per voter, encrypted under an ECN-held key in the provider's HSM, renewable (re-encrypt with a new key or transform) | Works for everyone; independent of agency uptime | The provider holds a biometric template database: needs the strongest protection and a legal basis |
| **R3. Re-scan the passport chip** | Nothing | Strong; offline-verifiable | Needs NFC and the passport at hand every time |

Recommendation: **R1 where an agency reference exists, R3 as the voter's alternative, R2 only if ECN decides the availability risk outweighs the retention risk.** If R2 is chosen, store the template only inside the HSM boundary and delete it after the last election it is needed for.

---

## 10. Cryptography

### 10.1 Threat horizon

Biometric and identity data stay sensitive for the person's lifetime. Anything captured in transit today and decrypted by a future quantum computer is still harmful in 2040. NIST's final transition report (IR 8547, October 2026) deprecates all quantum-vulnerable public-key algorithms, including P-256 and Ed25519, after 2030 and disallows them after 2035. It recommends ML-KEM-768 as the default post-quantum key encapsulation mechanism.

### 10.2 Choices

| Use | Now | Notes |
|---|---|---|
| TLS, phone to provider | TLS 1.3 with **X25519MLKEM768** preferred | Already on by default in Chromium (so in Android WebView) and in iOS 26 networking and WKWebView. Server must support it; older clients fall back to X25519. No custom TLS stacks or pinning setups in the app that would bypass the platform's hybrid support. |
| Evidence encryption, TCM to evidence intake | HPKE with a hybrid X25519 + ML-KEM-768 KEM, AES-256-GCM | Protects evidence even if TLS is terminated at a load balancer or CDN. Intake private keys in an HSM. |
| Provider to agency appliances | mTLS with hybrid key exchange, plus HPKE hybrid for probes | Same reasoning. |
| Data at rest | AES-256-GCM, keys wrapped by HSM keys | Symmetric crypto at 256-bit keys remains acceptable. |
| Assertions (contract) | ECDSA P-256 now, **with an `alg` field**; add hybrid P-256 + ML-DSA-65 before 2030 | VoteTorrent's schema verifies secp256k1 and P-256 only (`SignatureValid`, `SignatureValidP256`); ML-DSA needs a new Quereus function. Plan that work in VoteTorrent now. |
| Device keys (StrongBox, Secure Enclave) | P-256 | Phone secure hardware does not offer post-quantum keys yet. Acceptable for short-lived device binding; revisit as hardware support arrives. |
| `subjectRef` | HMAC-SHA256 under ECN's HSM key | Symmetric; not affected by quantum attacks in practice. |
| E-passport chip crypto | Whatever the issuing state used (classical) | We verify at registration time and keep the signed result; we never need to re-verify the chip in 2035. |

### 10.3 Key management

- HSMs certified to FIPS 140-3 Level 3 or equivalent for evidence intake keys, assertion signing keys and ECN's `subjectRef` key.
- Key ceremonies with M-of-N custodians drawn from ECN and an independent observer; ceremony records published.
- Separate keys per purpose and per environment; rotation schedule written down before go-live.
- Assertion signing keys registered as `VerificationProviderKey` rows (contract, 7.1), revocable.

---

## 11. Testing and certification

| What | Standard / method | Who | Target |
|---|---|---|---|
| Presentation attack detection | ISO/IEC 30107-3:2023 | Accredited lab (ISO/IEC 17025) | Pass at the higher PAI-species level (the "Level 2" tier of iBeta / FIDO schemes) or better, on the exact app build and devices we ship |
| Injection attack detection | CEN/TS 18099:2024 (ISO/IEC 25456 when published) | Accredited lab that evaluates against 18099 | "High" |
| Face verification accuracy and bias | ISO/IEC 19795 methods; FIDO Face Verification certification as a reference | Accredited lab plus our own evaluation on Nepali data | FMR/FNMR per demographic group, reported publicly |
| Face image quality | ISO/IEC 29794-5:2025 via OFIQ | In-house | Quality gate tuned on Nepali captures |
| Document verification | ICAO 9303 conformance (chip reading, PA, AA, CA, PACE); test passports from both generations | In-house plus Department of Passports | All test documents read and verified |
| Application security | OWASP MASVS, including the resilience controls, for the app; penetration test of provider and appliance | Independent firm | No high findings open at launch |
| Matcher appliance | Source review, reproducible-build check, template-inversion and rate-limit tests | Independent reviewers | Signed off before agencies install it |
| End-to-end red team | Attempts to register a fake or duplicate voter by any route | Independent team, including deepfake specialists | Findings fixed and retested |
| Privacy | Data protection impact assessment | ECN with counsel | Approved before pilot |

Important: ISO/IEC 30107-3 covers attacks presented to the capture device only, and CEN/TS 18099 excludes presentation attacks. Both are needed, and a vendor's certificate covers the vendor's configuration, not our integration. Our own build must be tested.

---

## 12. Data handling

| Data | Where | Retention |
|---|---|---|
| Raw face frames | Evidence store (encrypted) | Until decision plus appeal window (proposal: 90 days), then deleted; hashes kept |
| Document images and chip data | Evidence store (encrypted) | Same as above; the signed check results are kept |
| Probe crops sent to appliances | Appliance memory only | Deleted after the call |
| Agency galleries | Agency only | Agency's policy |
| Re-verification template (only if R2) | HSM boundary | Until the last election it serves |
| Check results, signed decisions, evidence hashes | Audit store | Election records period set by ECN |
| `subjectRef` and claims | Assertion, sealed in VoteTorrent's private tier | Per VoteTorrent registrant expiry |

No biometric data in logs, analytics, crash reports or support tickets. Crash reporting in the TCM must be off or scrubbed. Support staff see check names and outcomes, never images, unless they are officers handling an appeal under audit.

---

## 13. Operations

- **Capacity.** Plan for registration peaks before deadlines and for the per-election check window. Queue sessions when agencies are slow; never fail open.
- **Agency outages.** NID authentication was down for weeks in mid-2026. If an agency is down: accept route A where it passes alone (if ECN allows), queue appliance checks and finish the registration later, extend windows if needed. State this policy in advance.
- **Missions.** Equip the missions with the most Nepali residents first (for example in the Gulf states and Malaysia) with assisted kiosks and staff training.
- **Language and support.** Nepali and English throughout; short video guides; a helpline.
- **Monitoring.** Pass and fail rates by check, route, device model, country and demographic group; alerts on sudden changes (attack campaigns or regressions).

---

## 14. Delivery plan

| Phase | Content | Exit criteria |
|---|---|---|
| 0. Agreements | Legal basis and data sharing with DoNIDCR, Department of Passports and ECN; assurance target adopted; appliance hosting agreed; vendor shortlist for PAD/IAD | Signed agreements; written policy |
| 1. Foundations | TCM (MRZ OCR, NFC chip reading, capture, attestation, evidence sealing); evidence intake; document verifier with PKD and both CSCA generations; appliance prototype on synthetic and consented data | E-passports of both generations verified end to end on 10+ device models, including low-end Android |
| 2. Biometrics | PAD/IAD integration; challenge design; Nepali evaluation set; threshold calibration; quality gate | Internal results at target; freedom-to-operate review done |
| 3. Certification and security | ISO/IEC 30107-3 and CEN/TS 18099 lab tests; penetration tests; red team; DPIA | Certificates and reports; no open high findings |
| 4. Pilot | One or two countries with strong mission presence; assisted kiosks in parallel | Agreed pass rates, fraud findings reviewed, voter feedback |
| 5. Scale | All missions; per-election check rehearsed | Load test at projected peak |

---

## 15. Changes to the identity provider contract

These changes have been applied to `doc/identity-provider-contract.md`:

- `route`: `epassport-chip | passport-record | nid | assisted`.
- `checks`: add `chip` (passive authentication), `anti-clone` (Active or Chip Authentication, verified by the server), `record` (agency record check), `injection` (IAD), and `match-agency` alongside `face` (chip photo or agency photo). `face`, `liveness` and `injection` are mandatory on every route.
- Add `tst`, timestamp tokens over `sig`, so the authority checks the signing time against a trusted clock rather than the provider's `issuedAt`.
- Add `alg` to the assertion and allow a hybrid signature list.
- Add `sources` (count of independent references matched) so the authority can apply the section 5.6 policy without reading evidence.

---

## 16. Open questions for ECN and the agencies

1. **Department of Passports:** an API for record checks (status, citizenship number) and hosting of the matcher appliance against passport enrolment photos? Both e-passport generations' CSCA certificates and chip profiles (BAC, PACE, AA, CA)?
2. **DoNIDCR:** a record API for ECN's registration system, and hosting of the appliance (or an existing ABIS 1:1 service that returns decisions without scores)? Is the NID chip readable by phones, and is its data signed?
3. **ECN:** ECN already receives biometric data from DoNIDCR for its voter roll. Should the appliance run at ECN against that copy rather than at DoNIDCR? (Fewer agencies in the critical path, but ECN then holds a biometric gallery.)
4. **Policy:** is a chip-only verification (with anti-cloning and the face match against the chip photo) enough for automatic approval, or are two sources always required? A chip without anti-cloning is never enough alone.
5. **Policy:** are expired passports acceptable as identity evidence if the agency record confirms the person?
6. **Policy:** 1:N face search for duplicates: allowed or not?
7. **Policy:** re-verification reference option R1, R2 or R3 (section 9).
8. **Legal:** the legal basis under the Privacy Act 2075 for each processing step, including cross-border capture from abroad and hosting location.
9. **Procurement:** build, buy or license for PAD/IAD, and the condition that it runs on ECN-controlled infrastructure.

---

## 17. References

Standards and guidance
- ISO/IEC 30107-3:2023, Biometric presentation attack detection, Part 3: Testing and reporting. https://www.iso.org/standard/79520.html
- CEN/TS 18099:2024, Biometric data injection attack detection. https://www.evs.ee/en/cen-ts-18099-2024
- ISO/IEC WD 25456, Biometric data injection attack detection (in development). https://www.iso.org/standard/90473.html
- ISO/IEC 29794-5:2025, Face image quality; OFIQ reference implementation. https://www.iso.org/standard/81005.html , https://www.eulisa.europa.eu/news-and-events/news/eu-lisa-joins-maintenance-effort-biometric-open-source-face-image-quality-tool
- ICAO Doc 9303 Part 11, Security mechanisms for MRTDs. https://icao.int/sites/default/files/publications/DocSeries/9303_p11_cons_en.pdf
- NIST SP 800-63A-4, Identity proofing and enrollment (July 2025). https://pages.nist.gov/800-63-4/
- ETSI TS 119 461 V2.1.1 (2025-02), Identity proofing. https://www.etsi.org/deliver/etsi_TS/119400_119499/119461/02.01.01_60/ts_119461v020101p.pdf
- ANSSI and BSI joint paper on remote identity proofing. https://cyber.gouv.fr/sites/default/files/document/ANSSI_BSI_Joint_Paper_remote_identity_proofing_for_EUDI.pdf
- FIDO Alliance Biometrics Requirements (Face Verification for IdV). https://fidoalliance.org/specs/biometric/requirements/Biometrics-Requirements-v4.1-fd-20250106.html
- NIST IR 8547 (final, Oct 2026), Transition to post-quantum cryptography standards. https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf
- Apple: quantum-secure TLS in iOS 26. https://support.apple.com/en-gb/122756
- W3C Web NFC (scope excludes ISO-DEP). https://w3c.github.io/web-nfc
- NIST FRTE demographics. https://pages.nist.gov/frvt/html/frvt_demographics.html

Nepal
- E-passport launch, Nov 2021; MRP from Dec 2010. https://kathmandupost.com/national/2021/11/17/nepal-to-start-issuing-e-passports-from-today
- Nepal as 80th ICAO PKD member (IDEMIA case study). https://www.idemia.com/wp-content/uploads/2022/08/nepal-epassports-idemia-case-study-202208.pdf
- Veridos e-passports, launched July 2026. https://kathmandupost.com/national/2026/07/14/nepal-launches-german-supplied-e-passport-amid-widespread-glitches
- Handwritten passports invalid from Nov 2015. https://kathmandupost.com/national/2015/11/23/manual-passports-no-longer-valid
- ECN integrates NID biometrics for online voter registration (Nov 2025). https://www.biometricupdate.com/202511/nepal-election-commission-integrates-national-id-biometrics
- NID outage, 2026. https://www.biometricupdate.com/202608/nepals-national-id-outage-disrupts-passports-banking-and-government-services
- NID card chip contents. https://www.biometricupdate.com/201812/idemia-delivers-machine-readable-biometric-id-card-to-nepal
- Citizenship and NID records linked. https://idtechwire.com/nepal-makes-national-id-verification-mandatory-for-new-digital-wallets/
- Individual Privacy Act 2075. https://lpr.adb.org/sites/default/files/resource/%5Bnid%5D/nepal-the-privacy-act-2075-2018-english.pdf

Bangladesh model
- Postal Vote BD: NID data entry, face recognition with liveness against NID records. https://www.ecs.gov.bd/bec/public/files/Probasi%20voting/Ensuring%20Inclusive%20Diaspora%20Voter%20Registration%20for%20Bangladesh.pdf

Template inversion
- Otroshi Shahreza and Marcel, reconstruction of faces from protected templates (FG 2024). https://infoscience.epfl.ch/entities/publication/18da8017-1a33-40a2-906f-c78b7149441c
- Reconstruction from binary authentication results (2026). https://arxiv.org/html/2601.17620v1
