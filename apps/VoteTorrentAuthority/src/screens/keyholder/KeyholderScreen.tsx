import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, ScrollView, StyleSheet, View } from "react-native";
import { ExtendedTheme, useFocusEffect, useNavigation, useRoute, useTheme } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { DKG_ROUND_DEADLINE_MS } from "@votetorrent/vote-core";
import type { IElectionEngine, InviteStatus, KeyholderDkgStatus, SentKeyholderInvite } from "@votetorrent/vote-core";
import { ThemedText } from "../../components/ThemedText";
import { CustomButton } from "../../components/CustomButton";
import { InlineError } from "../../components/InlineError";
import { globalStyles } from "../../theme/styles";
import type { NavigationProp } from "../../navigation/types";
import { useApp } from "../../providers/AppProvider";
import { useCurrentOfficerScopes } from "../../hooks/useCurrentOfficerScopes";
import { keyholderDkgRunner, type KeyholderDkgSeatView } from "../../engines/keyholder-dkg-runner";
import type { KeyholderDkgRowState } from "./keyholder-dkg-driver";
import { KeyholderDkgStatusRow } from "./components/KeyholderDkgStatusRow";
import { KeyholderDkgOverdueNotice } from "./components/KeyholderDkgOverdueNotice";
import { overdueKeyholderLabels } from "./keyholder-dkg-overdue";
import { keyholderDkgShowsStayNotice } from "./keyholder-dkg-poll";
import { KEYHOLDER_INVITE_STATE_META, keyholderInviteState } from "./keyholder-invite-status";

type KeyholderParams = {
	keyholder: InviteStatus<SentKeyholderInvite>;
	electionEngine: IElectionEngine;
	authorityId?: string;
};

export function KeyholderScreen() {
	const { t } = useTranslation();
	const { colors } = useTheme() as ExtendedTheme;
	const navigation = useNavigation<NavigationProp>();
	const { keyholder: routeKeyholder, electionEngine, authorityId } = useRoute().params as KeyholderParams;
	const { getEngine } = useApp();
	// Invite (send or re-send this seat's invitation) is the officer's action and needs the 'ik'
	// (Invite Keyholders) scope; the keyholder's own phone opens this same screen to follow key
	// generation, so the button shows only to an officer holding 'ik' at the election's authority.
	// Fails closed: hidden while loading, without an authorityId, or when the lookup fails. Not a
	// security boundary (useCurrentOfficerScopes' header): the schema refuses an unscoped invite anyway.
	const { scopes, loading: scopesLoading } = useCurrentOfficerScopes(authorityId ?? "");
	const canInvite = !!authorityId && !scopesLoading && scopes?.includes("ik") === true;
	// UAT 62 M: the route param is a snapshot taken when the card was tapped. Each focus re-reads
	// the election and swaps in the same-named keyholder from the engine, so an accept (or decline)
	// that happened since shows here without leaving the screen.
	const [keyholder, setKeyholder] = useState<InviteStatus<SentKeyholderInvite>>(routeKeyholder);

	useLayoutEffect(() => {
		navigation.setOptions({ title: t("keyholder") });
	}, [navigation, t]);

	// INV-03: navigate to KeyholderInvitation in send mode, passing the engine and keyholder
	// so the send screen can call electionEngine.inviteKeyholder (un-gated by 21-05).
	const onInvite = () => {
		navigation.navigate("KeyholderInvitation", {
			mode: "send",
			electionEngine,
			keyholder,
		});
	};

	const seedInvite = keyholder.invite;

	// Key generation is driven by the app-level runner (engines/keyholder-dkg-runner.ts), not by this
	// screen: it keeps going while the keyholder uses other pages, and in the background. This page is a
	// view of the runner's state for its seat. Each focus re-reads the election (UAT 62 M: an accept since
	// the card was tapped shows here) and `watch`es the seat, which drives it afresh and wakes a seat
	// stopped by a declined prompt. A check with nothing due never prompts.
	const runner = keyholderDkgRunner();
	const [seat, setSeat] = useState<{ electionId: string; userId: string | undefined } | null>(null);
	const [seatView, setSeatView] = useState<KeyholderDkgSeatView | undefined>(undefined);
	const [detailsFailed, setDetailsFailed] = useState(false);
	// The fresh keyholder list feeds the advisory overdue notice (D-19 round-deadline ruling) with names.
	const [dkgKeyholders, setDkgKeyholders] = useState<ReadonlyArray<InviteStatus<SentKeyholderInvite>>>([]);
	// Results apply while the screen is mounted, not only while the focus that started the read is
	// still current: a blur and re-focus mid-drive must not strand the row on "loading".
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useFocusEffect(
		useCallback(() => {
			let focused = true;
			let unwatch: (() => void) | undefined;
			runner.setGetEngine(getEngine);
			// Opening this page also wakes this phone's other seats stopped by a declined prompt.
			void runner.resume();
			(async () => {
				try {
					const details = await electionEngine.getElectionDetails();
					const fresh = details.current?.keyholders?.find((k) => k.invite?.name === routeKeyholder.invite?.name);
					if (mounted.current) {
						if (fresh) setKeyholder(fresh);
						setDkgKeyholders(details.current?.keyholders ?? []);
						setDetailsFailed(false);
					}
					if (!focused) return;
					const next = { electionId: details.election.id, userId: (fresh ?? routeKeyholder).result?.invokedId };
					unwatch = runner.watch(next.electionId, next.userId);
					if (mounted.current) setSeat(next);
				} catch (err) {
					// The election read rejected: no row, and plain copy. Only the error name is logged; the
					// message can carry engine text. The next focus tries again.
					console.warn("KeyholderScreen: DKG status read failed", err instanceof Error ? err.name : "unknown");
					if (mounted.current) setDetailsFailed(true);
				}
			})();
			return () => {
				focused = false;
				unwatch?.();
			};
		}, [electionEngine, getEngine, routeKeyholder, runner])
	);

	// Follow the runner's state for this page's seat.
	useEffect(() => {
		if (!seat) return;
		const update = () => {
			if (mounted.current) setSeatView(runner.view(seat.electionId, seat.userId));
		};
		update();
		return runner.subscribe(update);
	}, [seat, runner]);

	const dkgRowState: KeyholderDkgRowState | null = detailsFailed ? null : seatView ? seatView.rowState : "loading";
	const dkgStatus: KeyholderDkgStatus | null = detailsFailed ? null : seatView?.status ?? null;
	const dkgError = seatView?.error;
	const dkgErrorMessage = detailsFailed
		? t("keyholderDkgLoadError")
		: dkgError
			? dkgError.authDenied
				? t("deviceSigningErrorGeneric")
				: dkgError.code === "peer-unavailable"
					? t("peerWriteUnavailable")
					: t("keyholderDkgError")
			: "";

	const overdueLabels = overdueKeyholderLabels(dkgStatus, dkgKeyholders, t("dkgOverdueUnnamed"));

	return (
		<ScrollView style={styles.container}>
			<View style={styles.section}>
				<View style={styles.detail}>
					<ThemedText type="defaultSemiBold">{t("name")}: </ThemedText>
					<ThemedText>{seedInvite?.name ?? t("keyholderUnnamed")}</ThemedText>
				</View>
				<View style={styles.detail}>
					<ThemedText type="defaultSemiBold">{t("keyholderStatusLabel")}: </ThemedText>
					<ThemedText testID="keyholder-invite-status">{t(KEYHOLDER_INVITE_STATE_META[keyholderInviteState(keyholder)].labelKey)}</ThemedText>
				</View>
				{keyholderInviteState(keyholder) === "accept-again" ? (
					<ThemedText testID="keyholder-reaccept-officer-note">{t("keyholderReacceptOfficerNote")}</ThemedText>
				) : null}
				{dkgRowState !== null ? <KeyholderDkgStatusRow state={dkgRowState} /> : null}
				{keyholderDkgShowsStayNotice(dkgRowState) ? (
					<View testID="keyholder-dkg-stay-notice" style={styles.stayNotice}>
						<ActivityIndicator size="small" color={colors.accent} />
						<ThemedText type="small" style={[styles.stayText, { color: colors.textSecondary }]}>
							{t(Platform.OS === "ios" ? "keyholderDkgRunsWhileOpen" : "keyholderDkgRunsInBackground")}
						</ThemedText>
					</View>
				) : null}
				<KeyholderDkgOverdueNotice labels={overdueLabels} hours={DKG_ROUND_DEADLINE_MS / 3600000} />
				<InlineError message={dkgErrorMessage} />
			</View>
			{canInvite ? (
				<View style={styles.section}>
					<CustomButton
						title={t("invite")}
						icon="paper-plane"
						backgroundColor={colors.accent}
						size="thin"
						onPress={onInvite}
					/>
				</View>
			) : null}
		</ScrollView>
	);
}

const localStyles = StyleSheet.create({
	detail: {
		flexDirection: "row",
		marginBottom: 8,
	},
	stayNotice: {
		flexDirection: "row",
		alignItems: "flex-start",
		marginTop: 8,
	},
	stayText: {
		marginLeft: 8,
		flexShrink: 1,
	},
});

const styles = { ...globalStyles, ...localStyles };

export default KeyholderScreen;
