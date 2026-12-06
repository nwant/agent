import type { RiskFlag } from './risk-flags';

/** The badge: a short name for the kind of risk. What it means is in RISK_FLAG_DESCRIPTIONS, shown on hover. */
export const RISK_FLAG_LABELS: Record<RiskFlag, string> = {
    runsWithoutKeyPress: 'Auto-run',
    typesIntoHost: 'Types for you',
    opensLauncherOrShell: 'Runs programs',
    cannotBeChecked: 'Dynamic',
    changesKeyboard: 'Keyboard setting',
    lockout: 'Lockout',
};

/** What each flag means, in full, for the badge's hover. */
export const RISK_FLAG_DESCRIPTIONS: Record<RiskFlag, string> = {
    runsWithoutKeyPress: 'Runs without a key press: a macro the keyboard starts by itself, such as at power-on or on a '
        + 'keymap change, or a macro one of those calls.',
    typesIntoHost: 'Sends keystrokes or text to your computer.',
    opensLauncherOrShell: 'Opens Terminal, Spotlight or Run and types into it, which can start any program.',
    cannotBeChecked: 'The macro decides what to do while it runs (conditions, variables, loops), so what it does '
        + 'can\'t be checked from here.',
    changesKeyboard: 'Changes how the keyboard itself behaves, such as a setting or a key that switches layer or keymap.',
    lockout: 'Could cut you off: the last way back to a layer or keymap goes away, or it runs a command such as '
        + 'reset or switch host.',
};
