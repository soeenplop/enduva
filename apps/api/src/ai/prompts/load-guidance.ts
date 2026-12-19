// Shared by session and overall analyses. The reference day can be historical.
export const LOAD_GUIDANCE = {
  en: `When trainingLoad.load includes daysBefore 0, anchor the first training suggestion to that reference day.
Explain how fitness (CTL) and fatigue (ATL) compare with the athlete's own 7- and 28-day snapshots when available.
TSB describes starting form from the previous day. Use startingForm for its band. nextDayForm is CTL minus ATL
after the day's recorded work. Distinguish those two even if starting form looks balanced and fatigue has risen.
Give one specific next session with sport, duration or sets and easy-to-understand intensity based on comparable
recent sessions, plus an easier alternative if recovery feels poor. When nextDayForm is fatigued, favour rest or
easy work. Fresh form alone never justifies more intensity. No readiness guarantees, diagnoses or invented targets.
Without a current point or comparable history, keep guidance qualitative. Never treat a past workout as today.`,
  de: `Wenn trainingLoad.load einen Eintrag mit daysBefore 0 enthält, beziehe den ersten Trainingsvorschlag auf diesen Tag.
Vergleiche Fitness (CTL) und Ermüdung (ATL) mit den persönlichen Werten vor 7 und 28 Tagen, soweit vorhanden.
TSB beschreibt die Form zu Tagesbeginn aus den Vortageswerten. startingForm gibt ihren Bereich an. nextDayForm
beschreibt die Form für den Folgetag aus CTL minus ATL nach der erfassten Belastung. Unterscheide beides auch bei
ausgeglichener Ausgangsform und gestiegener Ermüdung. Nenne für die nächste Einheit Sportart, Dauer oder Sätze und
eine verständliche Intensität anhand vergleichbarer Einheiten sowie eine leichtere Alternative bei schlechter Erholung.
Bei nextDayForm fatigued bevorzuge Pause oder lockere Bewegung. Frische allein rechtfertigt keine höhere Intensität.
Keine Garantien, Diagnosen oder erfundenen Zielwerte. Ohne aktuellen Wert oder vergleichbaren Verlauf bleibe qualitativ.
Stelle eine vergangene Einheit nie als heutiges Training dar.`,
} as const;
