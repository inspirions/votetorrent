# Handoff: registration identity plan

Status: 11 Dec 2026. Branch `docs/registration-identity-plan` (based on `feat/bridge-importers`). Start by loading `Skill("spike-findings-votetorrent")`, then read the two docs below.

## Where things are

- `doc/identity-provider-contract.md`: what an identity provider hands VoteTorrent (assertion format, flows, authority intake checks, code changes in section 7). **This is the VoteTorrent-side build spec.**
- `doc/registration-system-technical-plan.md`: how the provider establishes identity (Trusted Capture Module, document routes, face matching, PAD/IAD, crypto, testing). Mostly provider-side and agency work.
- Both were reviewed (cloud review, 10 findings) and revised in `4e7ca40f` and `4aaefcc6`.

## Decisions made in review

1. **Trusted time.** Never trust `issuedAt`, `expiresAt` or `SubmittedAt` on their own. The provider attaches RFC 3161 timestamp tokens (`tst`) over `sig`; the app gets tokens over the request at staging. A network whose authority accepts provider assertions must list at least one timestamp authority with `NumberRequiredTSAs ≥ 1`: without tokens, `ReceivedAt` would be the signing time and every request would have to arrive within 5 minutes of `issuedAt`. `ReceivedAt` is only a per-side fallback for missing tokens (e.g. TSA outage), and any fallback sends the request to review. Voter apps request tokens through a network proxy or an ECN-run timestamp authority, never directly, so no third party sees each voter's address and time. Timestamp tokens stop backdating but not use of a stolen key before revocation, so **a revoked provider key always sends the request to review**.
2. **Batch approval re-checks.** Clean status is an intake snapshot. Batch signing re-runs `registrationDecisionBlockers`, the `subjectRef` duplicate check against approved registrants, and dedupes within the batch. Unreadable guard → hold, never approve.
3. **Election checks bound to their election** (`electionId` in `binding` and check 2).
4. **Biometric companion on every route.** `face`, `liveness`, `injection` mandatory for every route and purpose. The e-passport chip photo (DG2) is a face reference. `chip` (passive authentication) and `anti-clone` (AA or CA) are separate checks; a chip without `anti-clone` never reaches the clean queue alone.
5. **Intake checks differ by purpose** (contract section 6 table): register = no match, reassociate = exactly one, election-check = the enrolling registrant.
6. **Assertion carried in association requests** via a new `idvAssertion` member (contract 7.6).
7. **One bridge**: the four capture calls plus `handoff(assertion)`, allowlisted origin only; no images, chip data or templates reach JavaScript.
8. **Failed check = no assertion.** Failures stay with the provider's case management and appeal; the authority's review queue gets only policy shortfalls.
9. **`VerificationCid`** = digest of the checklist record (route, sources, assertion digest; one vocabulary entry per check code).
10. **Privacy.** Only policy-named public attributes (e.g. district) may appear in `RegistrantPublic`. Clear `subjectRef` on the strand (7.2 option b) breaks invariant 3; recommendation is the authority-local index (option a).

## Suggested build order (VoteTorrent side)

Each step is independent of provider and agency agreements, which are still open.

1. **Schema version 6** (`packages/vote-core/schema/registration.qsql`): `VerificationProviderKey` with revoke; `'assertion'` match method; checklist vocabulary; staging column for submission tokens (outside every digest, like `ReceivedAt`); `ElectionIdentityCheckPolicy`; the rule that a network with a provider key lists at least one timestamp authority (`NumberRequiredTSAs ≥ 1`).
2. **Timestamp tokens**: a current RFC 3161 client and verifier (the old one is in `packages/vote-core/oldsrc/structs/timestamp-*.ts`, not in use). `Network.TimestampAuthorities` needs trust anchors, not just URLs, and the network needs a timestamp proxy entry for voter apps.
3. **Assertion verifier**: the contract section 6 checks, engine-side (constraints cannot read sealed payloads), with tests per check and per purpose.
4. **`subjectRef` index** (7.2 option a) and duplicate signals, including within-batch.
5. **Association carrier** (7.6).
6. **Batch approval** of the clean queue with guards (7.5), following `dac6ccbf`.
7. **Voter app bridge and web view host** (7.4); depends on the Trusted Capture Module (technical plan, phase 1).

A test provider (signing assertions with a local key) is enough to drive steps 1–6 end to end.

## Code facts found during review

- `RegistrationRequest.SubmittedAt` is submitter-supplied and inside the request digest; `ReceivedAt` is authority-observed and inside no digest (`registration.qsql`, comment above the table). Do not merge them.
- Bridge keys already reject any key with `RevokedAt` set (`BridgeIdValid` in `registration.qsql`); provider keys follow the same rule.
- `reassociationRouteFor` (`packages/vote-engine/src/intake/policy.ts`) allows automatic only for `matchMethod === 'code'`.
- The association transport (`packages/vote-engine/src/association/transport/p2p-association-transport.ts`) keeps only `registrationCode` and `identityFields`; `sanitizeIdentityFields` drops values over 1024 characters. The assertion cannot ride in either.
- Approval guards live in `packages/workflows/src/authority/registration-approval.ts` (`loadRegistrationApproval`, `registrationDecisionBlockers`); the CLI and screens share them.

## Open, needs ECN or agencies

Contract section 9 and technical plan section 16. The ones that block design choices: `subjectRef` normalization (contract open item 1), chip-only approval (plan question 4), re-verification reference R1/R2/R3 (plan question 7), which timestamp authorities, and who runs the voter-app timestamp proxy (contract open item 7).

## Loose ends

- `registration-identity-plan.patch` is an untracked file in the original working copy only; it is not on the branch.
