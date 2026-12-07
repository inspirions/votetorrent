/**
 * DateField — 2026-12-07, iPhone: "the election date selector in the iphone is also hard to select, e.g. if i
 * am selecting today's date and time". iOS ran Android's two-dialog flow on an inline picker that reports
 * every change: tapping the date already shown (today) reported nothing, so the time step never came, and
 * the first change to the time saved and closed the picker before the minutes could be set. iOS now uses
 * one date-and-time picker in a sheet; Done saves what it shows.
 */
import React from "react";
import renderer from "react-test-renderer";
import { Platform } from "react-native";
import { DateField, initialPickerDate } from "../DateField";
import { __resetPromptBlockersForTests, waitUntilRunnerMayPrompt } from "../../engines/prompt-blockers";

jest.mock("react-native-vector-icons/FontAwesome6", () => "FontAwesome6");
const mockT = (key: string) => key;
jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: mockT }) }));
jest.mock("@react-navigation/native", () => ({
	useTheme: () => ({
		dark: false,
		colors: { card: "c", border: "b", text: "t", textSecondary: "ts", accent: "a", primary: "p", background: "bg" },
	}),
}));

const NOW = new Date(2026, 11, 7, 12, 41, 10).getTime();
const originalOS = Platform.OS;

function setOS(os: "ios" | "android") {
	Object.defineProperty(Platform, "OS", { configurable: true, get: () => os });
}

function render(onChange: (iso: string) => void, value = "") {
	let tr!: renderer.ReactTestRenderer;
	renderer.act(() => {
		tr = renderer.create(<DateField title="Date" value={value} onChange={onChange} />);
	});
	return tr;
}

function press(tr: renderer.ReactTestRenderer, testID: string) {
	renderer.act(() => {
		tr.root.findByProps({ testID }).props.onPress();
	});
}

function openField(tr: renderer.ReactTestRenderer) {
	renderer.act(() => {
		// The pill is the first touchable in the row.
		tr.root.findAll((n) => typeof n.props.onPress === "function" && n.props.testID === undefined)[0]!.props.onPress();
	});
}

function pickers(tr: renderer.ReactTestRenderer) {
	return tr.root.findAll((n) => (n.type as unknown) === "DateTimePicker");
}

beforeEach(() => {
	jest.spyOn(Date, "now").mockReturnValue(NOW);
	__resetPromptBlockersForTests();
});

afterEach(() => {
	jest.restoreAllMocks();
	Object.defineProperty(Platform, "OS", { configurable: true, get: () => originalOS });
});

describe("initialPickerDate", () => {
	it("an unset field opens on the next whole 5 minutes", () => {
		expect(initialPickerDate(NOW).getTime()).toBe(new Date(2026, 11, 7, 12, 45, 0).getTime());
		const onBoundary = new Date(2026, 11, 7, 12, 45, 0).getTime();
		expect(initialPickerDate(onBoundary).getTime()).toBe(new Date(2026, 11, 7, 12, 50, 0).getTime());
	});
});

describe("DateField on iOS: one date-and-time sheet, Done saves what it shows", () => {
	beforeEach(() => setOS("ios"));

	it("today: Done with no change saves the date and time shown", () => {
		const onChange = jest.fn();
		const tr = render(onChange);
		openField(tr);
		const [picker] = pickers(tr);
		expect(picker!.props.mode).toBe("datetime");
		press(tr, "date-sheet-done");
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(new Date(2026, 11, 7, 12, 45, 0).toISOString());
		expect(pickers(tr)).toHaveLength(0);
	});

	it("changing the hour, then the minutes, keeps the sheet open; Done saves both", () => {
		const onChange = jest.fn();
		const tr = render(onChange);
		openField(tr);
		renderer.act(() => {
			pickers(tr)[0]!.props.onChange({ type: "set" }, new Date(2026, 11, 7, 15, 45, 0));
		});
		expect(onChange).not.toHaveBeenCalled();
		expect(pickers(tr)).toHaveLength(1);
		renderer.act(() => {
			pickers(tr)[0]!.props.onChange({ type: "set" }, new Date(2026, 11, 7, 15, 30, 27));
		});
		expect(onChange).not.toHaveBeenCalled();
		press(tr, "date-sheet-done");
		expect(onChange).toHaveBeenCalledWith(new Date(2026, 11, 7, 15, 30, 0).toISOString());
	});

	it("Cancel saves nothing", () => {
		const onChange = jest.fn();
		const tr = render(onChange, new Date(2026, 11, 9, 9, 0, 0).toISOString());
		openField(tr);
		renderer.act(() => {
			pickers(tr)[0]!.props.onChange({ type: "set" }, new Date(2026, 11, 10, 9, 0, 0));
		});
		press(tr, "date-sheet-cancel");
		expect(onChange).not.toHaveBeenCalled();
		expect(pickers(tr)).toHaveLength(0);
	});

	it("holds key-generation prompts while the sheet is open", async () => {
		const tr = render(jest.fn());
		openField(tr);
		let mayPrompt = false;
		void waitUntilRunnerMayPrompt().then(() => {
			mayPrompt = true;
		});
		await Promise.resolve();
		expect(mayPrompt).toBe(false);
		press(tr, "date-sheet-cancel");
		await renderer.act(async () => {
			await Promise.resolve();
		});
		expect(mayPrompt).toBe(true);
	});
});

describe("DateField on Android: the date dialog, then the time dialog (unchanged)", () => {
	beforeEach(() => setOS("android"));

	it("saves once, after the time is picked", () => {
		const onChange = jest.fn();
		const tr = render(onChange);
		openField(tr);
		expect(pickers(tr)[0]!.props.mode).toBe("date");
		renderer.act(() => {
			pickers(tr)[0]!.props.onChange({ type: "set" }, new Date(2026, 11, 8, 0, 0, 0));
		});
		expect(onChange).not.toHaveBeenCalled();
		expect(pickers(tr)[0]!.props.mode).toBe("time");
		renderer.act(() => {
			pickers(tr)[0]!.props.onChange({ type: "set" }, new Date(2026, 0, 1, 16, 20, 0));
		});
		expect(onChange).toHaveBeenCalledWith(new Date(2026, 11, 8, 16, 20, 0).toISOString());
		expect(pickers(tr)).toHaveLength(0);
	});
});
