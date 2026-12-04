/**
 * KeyholderDkgRunnerHost — starts the app-level key-generation runner (engines/keyholder-dkg-runner.ts)
 * and tells it when to look for this phone's keyholder seats again: when a network is open (and whenever
 * the open network or the engine accessor changes), and when a seat, a revision or an election key changes
 * on the open network. Mounted once under AppProvider in App.tsx; renders nothing.
 *
 * Looking for seats never prompts and costs nothing on a phone with no keyholder identity. Seats
 * stopped by a declined prompt stay stopped until the Keyholder page or the Tasks tab opens.
 */
import { useEffect } from "react";
import { useApp } from "../providers/AppProvider";
import { keyholderDkgRunner } from "../engines/keyholder-dkg-runner";
import { strandChanges } from "../engines/strand-changes";

const SEAT_TABLES = ["App.Keyholder", "App.ElectionRevision", "App.ElectionKey"];

export function KeyholderDkgRunnerHost() {
	const { getEngine, hasNetwork } = useApp();

	useEffect(() => {
		const runner = keyholderDkgRunner();
		runner.setGetEngine(getEngine);
		if (hasNetwork) void runner.discover();
	}, [getEngine, hasNetwork]);

	useEffect(
		() => strandChanges.subscribe(SEAT_TABLES, () => void keyholderDkgRunner().discover(), { label: "keyholder-dkg-runner" }),
		[],
	);

	return null;
}
