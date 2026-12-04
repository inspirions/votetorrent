/**
 * background-hold-setup.ts — wires the shared background hold (@votetorrent/attestation-native's
 * background-hold.ts) into the Voter: the translated notification copy, the workflows port, and the
 * Android headless keep-alive task. Called once from index.js.
 *
 * Long operations (a network join, a registration and its decision wait, a vote send, and any write
 * still held only on this phone) hold it, so they keep running when the voter leaves the app: on
 * Android for as long as they run (an ongoing notification says so), on iPhone for the few seconds iOS
 * allows.
 */
import {configureBackgroundHold, holdBackground, registerBackgroundKeepAliveTask, type BackgroundNotice} from '@votetorrent/attestation-native';
import {setBackgroundWorkPort} from '@votetorrent/workflows';
import i18n from '../i18n';

/** The reasons the Voter holds, each with its own notification title. */
export const VOTER_BACKGROUND_REASONS = ['network-join', 'registration', 'vote-send', 'share-changes'] as const;

/** The notification for `reason`; an unknown reason gets the generic title. */
export function voterBackgroundNotice(reason: string): BackgroundNotice {
	const known = (VOTER_BACKGROUND_REASONS as readonly string[]).includes(reason);
	return {
		channelName: i18n.t('common:background.channel'),
		title: i18n.t(known ? `common:background.${reason}.title` : 'common:background.generic.title'),
		text: i18n.t('common:background.text'),
	};
}

/** The notification while a fingerprint or Face ID step waits for the voter to open the app. */
export function voterApprovalNotice(): BackgroundNotice {
	return {
		channelName: i18n.t('common:background.channel'),
		title: i18n.t('common:background.approval.title'),
		text: i18n.t('common:background.approval.text'),
	};
}

export function setUpBackgroundHold(): void {
	configureBackgroundHold({noticeFor: voterBackgroundNotice, approvalNotice: voterApprovalNotice});
	setBackgroundWorkPort({hold: reason => holdBackground(reason)});
	registerBackgroundKeepAliveTask();
}
