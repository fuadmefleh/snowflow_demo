/**
 * Small always-visible local-player health readout, plus a brief "knocked
 * out" message shown for exactly as long as the knockout lasts.
 *
 * Local-only, on purpose — there is no server, and a remote player's health
 * is never tracked or shown to anyone but themselves (see the design spec).
 */

export class CombatHud {
    constructor() {
        this.root = document.getElementById("combat-hud");
        this.fill = document.getElementById("combat-hp-fill");
        this.label = document.getElementById("combat-hp-label");
        this.koMsg = document.getElementById("combat-ko-msg");
        this._showingKo = false;
    }

    /**
     * @param {number} hp
     * @param {number} hpMax
     * @param {boolean} knockedOut
     */
    update(hp, hpMax, knockedOut) {
        const pct = hpMax > 0 ? Math.max(0, Math.min(1, hp / hpMax)) : 0;
        this.fill.style.width = (pct * 100) + "%";
        this.label.textContent = Math.ceil(hp) + " / " + Math.ceil(hpMax);

        if (knockedOut && !this._showingKo) {
            this._showingKo = true;
            this.koMsg.classList.add("show");
        } else if (!knockedOut && this._showingKo) {
            this._showingKo = false;
            this.koMsg.classList.remove("show");
        }
    }

    show() {
        this.root.classList.add("show");
    }

    hide() {
        this.root.classList.remove("show");
        this.koMsg.classList.remove("show");
        this._showingKo = false;
    }
}
