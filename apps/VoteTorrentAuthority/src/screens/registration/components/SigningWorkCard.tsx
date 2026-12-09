/**
 * SigningWorkCard — on the Registration Requests inbox: the requests waiting for this officer's
 * signature (association requests to challenge or decide, decisions not yet on the network), and the
 * one officer sync that signs them.
 *
 * Opening the inbox starts that sync by itself, once for each new set of waiting requests, so the
 * officer answers one biometric prompt for the batch (on iOS one Face ID covers the whole sync; on
 * Android each signature still asks, the platform's per-use key rule). If the officer cancels, or the
 * sync leaves the same set waiting, the inbox does not ask again for that set: the card's button does.
 * A change while the inbox is open updates the card but never raises a prompt on its own.
 *
 * Renders nothing without the 'vrg' scope, without a peer binding, or with nothing waiting. Ids are
 * compared, never shown.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ExtendedTheme, useFocusEffect, useTheme } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import FontAwesome6 from "react-native-vector-icons/FontAwesome6";
import { ThemedText } from "../../../components/ThemedText";
import { globalStyles } from "../../../theme/styles";
import { ChipButton } from "../../../components/ChipButton";
import { useStrandChanges } from "../../../hooks/useStrandChanges";
import { resolveSyncBinding, type PeerSigningWork } from "../bulk-import-sync-model";

/** Per authority: the waiting set the inbox last started a sync for by itself (app lifetime). */
const autoStartedFor = new Map<string, string>();

/** Test hygiene only. */
export function resetSigningWorkAutoStartForTests(): void {
	autoStartedFor.clear();
}

function workKey(work: PeerSigningWork): string {
	return [...work.associationRequestIds, ...work.unpublishedDecisionIds].sort().join("|");
}

function workCount(work: PeerSigningWork | undefined): number {
	return work === undefined ? 0 : work.associationRequestIds.length + work.unpublishedDecisionIds.length;
}

export function SigningWorkCard({ authorityId, canWrite }: { authorityId: string; canWrite: boolean }) {
	const { t } = useTranslation();
	const { colors } = useTheme() as ExtendedTheme;
	const [work, setWork] = useState<PeerSigningWork | undefined>(undefined);
	const [running, setRunning] = useState(false);
	const [failed, setFailed] = useState(false);
	const runningRef = useRef(false);
	const unmountedRef = useRef(false);

	useEffect(() => {
		unmountedRef.current = false;
		return () => {
			unmountedRef.current = true;
		};
	}, []);

	const readWork = useCallback(async (): Promise<PeerSigningWork | undefined> => {
		const readSigningWork = resolveSyncBinding("peer")?.readSigningWork;
		if (!readSigningWork) return undefined;
		try {
			const next = await readSigningWork({ authorityId });
			if (!unmountedRef.current) setWork(next);
			return next;
		} catch {
			// A failed read leaves the card as it was; the next focus or change reads again.
			return undefined;
		}
	}, [authorityId]);

	const signNow = useCallback(async () => {
		const binding = resolveSyncBinding("peer");
		if (!binding || runningRef.current) return;
		runningRef.current = true;
		if (!unmountedRef.current) {
			setRunning(true);
			setFailed(false);
		}
		let ok = false;
		try {
			const report = await binding.syncNow({ authorityId });
			ok = report.errorItemIds.length === 0;
		} catch {
			// A cancelled prompt or a failed driver: the error text is never shown (it can carry peer text).
			ok = false;
		} finally {
			runningRef.current = false;
			if (!unmountedRef.current) {
				setRunning(false);
				setFailed(!ok);
			}
		}
		await readWork();
	}, [authorityId, readWork]);

	useFocusEffect(
		useCallback(() => {
			if (!canWrite) return;
			void (async () => {
				const next = await readWork();
				if (next === undefined || workCount(next) === 0) return;
				const key = workKey(next);
				if (autoStartedFor.get(authorityId) === key) return;
				autoStartedFor.set(authorityId, key);
				await signNow();
			})();
		}, [canWrite, authorityId, readWork, signNow]),
	);

	// Keeps the count current while the inbox is open; never starts a sync.
	useStrandChanges(
		["Registration.AssociationRequest", "Registration.RegistrationDecision"],
		() => {
			if (canWrite) void readWork();
		},
		"authority-signing-work",
	);

	const count = workCount(work);
	if (!canWrite || (count === 0 && !running)) return null;

	return (
		<View testID="registration-inbox-signing-work" style={[globalStyles.section, styles.card]} accessibilityLiveRegion="polite">
			<View style={styles.row}>
				<FontAwesome6 name="signature" size={14} color={colors.textSecondary} />
				<ThemedText type="small" style={{ flexShrink: 1 }}>
					{running ? t("signingWorkSigning") : t("signingWorkWaiting", { count })}
				</ThemedText>
			</View>
			{failed && !running ? (
				<ThemedText testID="registration-inbox-signing-work-failed" type="small" style={{ color: colors.textSecondary }}>
					{t("signingWorkNotFinished")}
				</ThemedText>
			) : null}
			<View testID="registration-inbox-signing-work-button">
				<ChipButton label={t("signingWorkSignNow")} disabled={running} onPress={() => void signNow()} />
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	card: {
		gap: 8,
	},
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
	},
});
