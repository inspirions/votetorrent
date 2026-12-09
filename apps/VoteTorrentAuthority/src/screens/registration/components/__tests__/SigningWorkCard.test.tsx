/**
 * SigningWorkCard — the inbox's "waiting for your signature" card (option b of the automatic-intake
 * design): opening the inbox starts one officer sync per NEW set of waiting requests; a cancelled or
 * unfinished sync is not retried automatically for the same set; a change while the inbox is open only
 * updates the count; nothing renders without 'vrg' or with nothing waiting. react-test-renderer only.
 */
import React from "react";
import renderer from "react-test-renderer";
import { SigningWorkCard, resetSigningWorkAutoStartForTests } from "../SigningWorkCard";
import { clearSyncBindings, registerSyncBinding, type PeerSigningWork } from "../../bulk-import-sync-model";

jest.mock("react-native-vector-icons/FontAwesome6", () => "FontAwesome6");
jest.mock("@votetorrent/vote-engine/rn", () => ({}), { virtual: true });
jest.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options && Object.keys(options).length > 0
				? key + "|" + Object.entries(options).map(([k, v]) => k + "=" + String(v)).join(",")
				: key,
	}),
}));

// Focus registry: each mount runs the focus callback once; `mockFocusAgain` simulates a re-focus.
let mockFocusCallbacks: Array<() => void | (() => void)> = [];
function mockFocusAgain(): void {
	for (const cb of mockFocusCallbacks) cb();
}
jest.mock("@react-navigation/native", () => ({
	useTheme: () => ({ colors: { textSecondary: "sentinel-textSecondary" } }),
	useFocusEffect: (cb: () => void | (() => void)) => {
		// eslint-disable-next-line @typescript-eslint/no-var-requires
		const ReactLib = require("react");
		ReactLib.useEffect(() => {
			mockFocusCallbacks.push(cb);
			const cleanup = cb();
			return () => {
				mockFocusCallbacks = mockFocusCallbacks.filter((c) => c !== cb);
				if (typeof cleanup === "function") cleanup();
			};
		}, [cb]);
	},
}));

// The strand-change hook: captured so a test can fire "a change while the inbox is open".
let mockStrandListener: (() => void) | undefined;
jest.mock("../../../../hooks/useStrandChanges", () => ({
	useStrandChanges: (_tables: readonly string[], onChange: () => void) => {
		mockStrandListener = onChange;
	},
}));

function work(association: string[], decisions: string[] = []): PeerSigningWork {
	return { associationRequestIds: association, unpublishedDecisionIds: decisions };
}

function bindPeer(opts: { works: PeerSigningWork[]; syncImpl?: () => Promise<unknown> }) {
	let i = 0;
	const readSigningWork = jest.fn(async () => opts.works[Math.min(i++, opts.works.length - 1)]!);
	const syncNow = jest.fn(
		opts.syncImpl ?? (async () => ({ syncedAt: "t", imported: 0, pending: 0, errorItemIds: [] as string[] })),
	);
	registerSyncBinding({ id: "peer", syncNow: syncNow as never, readSigningWork });
	return { readSigningWork, syncNow };
}

async function flush(): Promise<void> {
	await renderer.act(async () => {
		for (let n = 0; n < 5; n++) await Promise.resolve();
	});
}

async function mount(canWrite = true): Promise<renderer.ReactTestRenderer> {
	let tr!: renderer.ReactTestRenderer;
	await renderer.act(async () => {
		tr = renderer.create(<SigningWorkCard authorityId="auth-1" canWrite={canWrite} />);
	});
	await flush();
	return tr;
}

function has(tr: renderer.ReactTestRenderer, testID: string): boolean {
	return tr.root.findAll((n) => n.props.testID === testID).length > 0;
}

function text(tr: renderer.ReactTestRenderer): string {
	return JSON.stringify(tr.toJSON());
}

beforeEach(() => {
	clearSyncBindings();
	resetSigningWorkAutoStartForTests();
	mockFocusCallbacks = [];
	mockStrandListener = undefined;
});

describe("SigningWorkCard", () => {
	it("S1 opening the inbox with waiting requests starts one officer sync for the batch", async () => {
		const peer = bindPeer({ works: [work(["as-1", "as-2"], ["reg-1"]), work([])] });
		const tr = await mount();
		expect(peer.syncNow).toHaveBeenCalledTimes(1);
		expect(peer.syncNow).toHaveBeenCalledWith({ authorityId: "auth-1" });
		// After the sync, nothing is waiting: the card is gone.
		expect(has(tr, "registration-inbox-signing-work")).toBe(false);
	});

	it("S2 the same waiting set does not start a second sync on re-focus or remount; the button still does", async () => {
		const peer = bindPeer({
			works: [work(["as-1"])],
			syncImpl: async () => {
				throw new Error("prompt cancelled");
			},
		});
		const tr = await mount();
		expect(peer.syncNow).toHaveBeenCalledTimes(1);
		expect(has(tr, "registration-inbox-signing-work-failed")).toBe(true);
		expect(text(tr)).toContain("signingWorkWaiting|count=1");

		await renderer.act(async () => mockFocusAgain());
		await flush();
		expect(peer.syncNow).toHaveBeenCalledTimes(1);

		await renderer.act(async () => tr.unmount());
		const remounted = await mount();
		expect(peer.syncNow).toHaveBeenCalledTimes(1);
		await renderer.act(async () => remounted.unmount());

		const tr2 = await mount();
		const button = tr2.root.find((n) => n.props.testID === "registration-inbox-signing-work-button");
		await renderer.act(async () => {
			button.findByProps({ label: "signingWorkSignNow" }).props.onPress();
		});
		await flush();
		expect(peer.syncNow).toHaveBeenCalledTimes(2);
	});

	it("S3 a new waiting set starts a sync on the next focus", async () => {
		const peer = bindPeer({
			works: [work(["as-1"]), work(["as-1"]), work(["as-1", "as-2"]), work([])],
			syncImpl: async () => ({ syncedAt: "t", imported: 0, pending: 0, errorItemIds: ["as-1"] }),
		});
		await mount();
		expect(peer.syncNow).toHaveBeenCalledTimes(1);
		await renderer.act(async () => mockFocusAgain());
		await flush();
		expect(peer.syncNow).toHaveBeenCalledTimes(2);
	});

	it("S4 a change while the inbox is open updates the count and never starts a sync", async () => {
		const peer = bindPeer({ works: [work([]), work(["as-1", "as-2", "as-3"])] });
		const tr = await mount();
		expect(has(tr, "registration-inbox-signing-work")).toBe(false);
		await renderer.act(async () => mockStrandListener?.());
		await flush();
		expect(text(tr)).toContain("signingWorkWaiting|count=3");
		expect(peer.syncNow).not.toHaveBeenCalled();
	});

	it("S5 without the 'vrg' scope it reads nothing, starts nothing and renders nothing", async () => {
		const peer = bindPeer({ works: [work(["as-1"])] });
		const tr = await mount(false);
		await renderer.act(async () => mockStrandListener?.());
		await flush();
		expect(peer.readSigningWork).not.toHaveBeenCalled();
		expect(peer.syncNow).not.toHaveBeenCalled();
		expect(tr.toJSON()).toBeNull();
	});

	it("S6 with no peer binding attached it renders nothing", async () => {
		const tr = await mount();
		expect(tr.toJSON()).toBeNull();
	});
});
