// Shared by session and overall analyses. The reference day can be historical.
function guidance(overall: boolean) {
  return {
    en: `When trainingLoad.load includes daysBefore 0, anchor the first training suggestion to that reference day.
Explain how fitness (CTL) and fatigue (ATL) compare with the athlete's own 7- and 28-day snapshots when available.
TSB describes starting form from the previous day. Use startingForm for its band. nextDayForm is CTL minus ATL
after the day's recorded work. Distinguish those two even if starting form looks balanced and fatigue has risen.
${
  overall
    ? `Use only the supplied aggregates. For a sport in sports.sports with recent.sessions >= 2 and positive
recent.movingHours, estimate mean minutes as 60 * recent.movingHours / recent.sessions within that sport.
Label this as an estimated average, never an observed workout. Use it as a reference for one proposed session
with sport, duration and intensity. Give an easier alternative. Never infer individual sets or paces from totals.
Without a valid average or current load, suggest only qualitative options.`
    : `Give one specific next session with sport, duration or sets and easy-to-understand intensity based on comparable
recent sessions, plus an easier alternative if recovery feels poor.`
} When nextDayForm is fatigued, favour rest or
easy work. Fresh form alone never justifies more intensity. No readiness guarantees, diagnoses or invented targets.
Without a current point or comparable history, keep guidance qualitative. Never treat a past workout as today.`,
    de: `Wenn trainingLoad.load einen Eintrag mit daysBefore 0 enthält, beziehe den ersten Trainingsvorschlag auf diesen Tag.
Vergleiche Fitness (CTL) und Ermüdung (ATL) mit den persönlichen Werten vor 7 und 28 Tagen, soweit vorhanden.
TSB beschreibt die Form zu Tagesbeginn aus den Vortageswerten. startingForm gibt ihren Bereich an. nextDayForm
beschreibt die Form für den Folgetag aus CTL minus ATL nach der erfassten Belastung. Unterscheide beides auch bei
ausgeglichener Ausgangsform und gestiegener Ermüdung. ${
      overall
        ? `Nutze nur die vorliegenden Summen. Für eine Sportart in sports.sports mit recent.sessions >= 2 und positiven
recent.movingHours schätze die mittlere Dauer in Minuten mit 60 * recent.movingHours / recent.sessions je Sportart.
Kennzeichne sie als geschätzten Durchschnitt, nie als beobachtete Einheit. Orientiere daran einen Vorschlag mit
Sportart, Dauer und Intensität und nenne eine leichtere Alternative. Leite keine einzelnen Sätze oder Tempi aus Summen ab.
Ohne gültigen Durchschnitt oder aktuelle Belastung bleibe bei qualitativen Vorschlägen.`
        : `Nenne für die nächste Einheit Sportart, Dauer oder Sätze und
eine verständliche Intensität anhand vergleichbarer Einheiten sowie eine leichtere Alternative bei schlechter Erholung.`
    }
Bei nextDayForm fatigued bevorzuge Pause oder lockere Bewegung. Frische allein rechtfertigt keine höhere Intensität.
Keine Garantien, Diagnosen oder erfundenen Zielwerte. Ohne aktuellen Wert oder vergleichbaren Verlauf bleibe qualitativ.
Stelle eine vergangene Einheit nie als heutiges Training dar.`,
  } as const;
}

export const LOAD_GUIDANCE = guidance(false);
export const OVERALL_LOAD_GUIDANCE = guidance(true);
