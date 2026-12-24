import { App, TFile } from "obsidian";

import CrossLinksPlugin from "main";
import { getPropertyOrLinkTextInProperty } from "utils/obsidian";
import { DEFAULT_SETTINGS, MathContextSettings, NumberStyle, ResolvedMathSettings } from "settings/settings";
import { THEOREM_LIKE_ENVs, TheoremLikeEnvID } from "env";
import { capitalize } from "utils/general";


const ROMAN = ["", "C", "CC", "CCC", "CD", "D", "DC", "DCC", "DCCC", "CM",
    "", "X", "XX", "XXX", "XL", "L", "LX", "LXX", "LXXX", "XC",
    "", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];

export function toRomanUpper(num: number): string {
    if (!Number.isInteger(num) || num < 1) return String(num); // there is no Roman numeral for it
    // https://stackoverflow.com/a/9083076/13613783
    const digits = String(num).split("");
    let roman = "";
    let i = 3;
    while (i--) {
        // @ts-ignore
        roman = (ROMAN[+digits.pop() + (i * 10)] ?? "") + roman;
    }
    return Array(+digits.join("") + 1).join("M") + roman;
}

export function toRomanLower(num: number): string {
    return toRomanUpper(num).toLowerCase();
}

export const ALPH = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** Bijective base-26 (Excel-style): 1→A … 26→Z, 27→AA (not BA). */
export function toAlphUpper(num: number): string {
    if (!Number.isInteger(num) || num < 1) return String(num); // there is no letter for it
    let n = num;
    let result = "";
    while (n > 0) {
        n--;
        result = ALPH[n % 26] + result;
        n = Math.floor(n / 26);
    }
    return result;
}

export function toAlphLower(num: number): string {
    return toAlphUpper(num).toLowerCase();
}

export const CONVERTER = {
    "arabic": String,
    "alph": toAlphLower,
    "Alph": toAlphUpper,
    "roman": toRomanLower,
    "Roman": toRomanUpper,
}

export function formatTheoremCalloutType(plugin: CrossLinksPlugin, settings: { type: string, profile: string }): string {
    const profile = plugin.extraSettings.profiles[settings.profile];
    return profile?.body.theorem[settings.type as TheoremLikeEnvID] || capitalize(settings.type);
}

export function formatTitleWithoutSubtitle(plugin: CrossLinksPlugin, file: TFile, settings: ResolvedMathSettings): string {
    let title = formatTheoremCalloutType(plugin, settings);

    if (settings.number) {
        if (settings.number == 'auto') {
            if (settings._index !== undefined) {
                const num = +settings._index + (Number(settings.numberInit) || 0);
                const style = settings.numberStyle ?? DEFAULT_SETTINGS.numberStyle as NumberStyle;
                title += ` ${getNumberPrefix(plugin.app, file, settings)}${CONVERTER[style](num)}${settings.numberSuffix}`;
            }
        } else {
            title += ` ${settings.number}`;
        }
    }
    return title;
}

export function formatTitle(plugin: CrossLinksPlugin, file: TFile, settings: ResolvedMathSettings, noTitleSuffix = false): string {
    const title = formatTitleWithoutSubtitle(plugin, file, settings);
    return addSubTitle(title, settings, noTitleSuffix);
}

export function addSubTitle(mainTitle: string, settings: ResolvedMathSettings, noTitleSuffix = false) {
    let title = mainTitle;
    if (settings.title) {
        title += ` (${settings.title})`;
    }
    if (!noTitleSuffix && settings.titleSuffix) {
        title += settings.titleSuffix;
    }
    return title;
}

/** @param source The note title, or the value of a property, which is not always a string (e.g. `chapter: 1.2`) */
export function inferNumberPrefix(source: unknown, regExp: string): string | undefined {
    let pattern: RegExp;
    try {
        pattern = new RegExp(regExp);
    } catch {
        return undefined; // the setting is not a valid regular expression
    }
    const match = String(source).match(pattern);
    if (match && match[0]) {
        let prefix = match[0].trim();
        if (!prefix.endsWith('.')) prefix += '.';
        return prefix;
    }
}

/**
 * Get an appropriate prefix for theorem callout numbering.
 * @param file 
 * @param settings 
 * @returns 
 */
export function getNumberPrefix(app: App, file: TFile, settings: Required<MathContextSettings>): string {
    if (settings.numberPrefix) {
        return settings.numberPrefix;
    }
    const source = settings.inferNumberPrefixFromProperty ? getPropertyOrLinkTextInProperty(app, file, settings.inferNumberPrefixFromProperty) : file.basename;
    if (settings.inferNumberPrefix && source) {
        return inferNumberPrefix(
            source,
            settings.inferNumberPrefixRegExp
        ) ?? "";
    }
    return "";
}

/**
 * Get an appropriate prefix for equation numbering.
 * @param file 
 * @param settings 
 * @returns 
 */
export function getEqNumberPrefix(app: App, file: TFile, settings: Required<MathContextSettings>): string {
    if (settings.eqNumberPrefix) {
        return settings.eqNumberPrefix;
    }
    const source = settings.inferEqNumberPrefixFromProperty ? getPropertyOrLinkTextInProperty(app, file, settings.inferEqNumberPrefixFromProperty) : file.basename;
    if (settings.inferEqNumberPrefix && source) {
        const prefix = inferNumberPrefix(
            source,
            settings.inferEqNumberPrefixRegExp
        ) ?? "";
        return prefix;
    }
    return "";
}

export function formatLabel(settings: ResolvedMathSettings): string | undefined {
    const env = THEOREM_LIKE_ENVs[settings.type as TheoremLikeEnvID];
    if (settings.label && env) {
        return env.prefix + ":" + settings.labelPrefix + settings.label;
    }
}
