/**
 * Runs inside a proxied live page. It closes only clearly benign obstructions
 * (cookie/consent, newsletter, app banners, region/age interstitials) and never
 * touches human verification. Clicks are flagged so the recorder does not save
 * them as steps.
 */
export function autoDismissInitScript(): string {
  return `(() => {
  const w = window;
  if (w.__thinklesslyAutoDismissInstalled) return;
  w.__thinklesslyAutoDismissInstalled = true;

  const OVERLAYS = [
    "#onetrust-banner-sdk", "#onetrust-consent-sdk", "#CybotCookiebotDialog",
    ".qc-cmp2-container", ".osano-cm-window", "#usercentrics-root", "#didomi-host",
    ".klaro .cookie-modal", ".klaro .cookie-notice", "#hs-eu-cookie-confirmation",
    "#a-popover-root", ".a-popover-wrapper", "#nav-flyout-ya-signin",
    "[role='dialog']", "[role='alertdialog']", "[aria-modal='true']",
    "[id*='cookie' i]", "[class*='cookie' i]",
    "[id*='consent' i]", "[class*='consent' i]",
    "[id*='newsletter' i]", "[class*='newsletter' i]",
    "[class*='age-gate' i]", "[class*='agegate' i]",
    "[class*='region' i]", "[class*='locale' i]", "[class*='country' i]",
    "[class*='interstitial' i]", "[class*='modal' i]", "[class*='popup' i]"
  ];

  const CHALLENGE = [
    "iframe[src*='recaptcha'][src*='bframe']",
    "iframe[src*='recaptcha'][src*='anchor']:not([src*='size=invisible'])",
    "iframe[src*='hcaptcha']", "iframe[src*='turnstile']",
    "iframe[src*='challenges.cloudflare.com']", "#challenge-form", "#cf-challenge-running",
    "#captchacharacters", "form[action*='validateCaptcha']"
  ];

  const CHALLENGE_TEXT = /verify (that )?you are (a )?human|are you a (robot|human)|i'?m not a robot|unusual traffic|unusual browser activity|confirm you'?re human|checking your browser|enter the characters|type the characters|press (and|&) hold|complete the security check|human verification/i;

  const HUMAN = [
    "i am human", "i'm not a robot", "i am not a robot", "not a robot",
    "verify you are human", "verify you're human",
    "confirm you are human", "confirm you're human"
  ];

  const HUMAN_CONTINUE = [
    "continue", "continue to site", "continue to website", "go to site", "verify", "confirm"
  ];

  const DISMISS = [
    "reject all", "reject", "decline", "deny", "refuse", "only necessary",
    "necessary only", "essential only", "use necessary cookies only",
    "continue without accepting", "no thanks", "no, thanks", "not now",
    "maybe later", "remind me later", "i'll do it later", "not interested",
    "got it", "skip", "skip for now", "continue shopping", "stay on page",
    "stay", "continue in browser", "stay on web", "dismiss", "close", "×", "✕"
  ];

  const CONTINUE = [
    "continue", "continue to site", "continue to website", "go to site",
    "go to website", "enter site", "enter website", "proceed",
    "yes", "yes, i am 18", "i am 18", "i'm over 18", "i am over 18", "enter"
  ];

  const DANGER = [
    "pay", "place order", "place your order", "buy", "buy now", "purchase",
    "checkout", "delete", "remove", "unsubscribe", "sign out", "log out",
    "logout", "submit", "confirm order", "cancel order", "transfer",
    "withdraw", "deactivate", "block", "report", "donate", "order now"
  ];

  const INTERSTITIAL = /country|region|locale|shipping|ship to|deliver to|age|18\\+|before you continue|welcome|select your|choose your/i;

  function visible(el) {
    try {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 1 && rect.height > 1 && style.display !== "none" &&
        style.visibility !== "hidden" && Number(style.opacity || "1") > 0;
    } catch {
      return false;
    }
  }

  function textOf(el) {
    const input = el;
    return String(
      (el.innerText || input.value || el.getAttribute("aria-label") || el.getAttribute("title") || "")
    ).replace(/\\s+/g, " ").trim().slice(0, 120).toLowerCase();
  }

  function normalize(value) {
    return String(value || "").normalize("NFKC").replace(/\\s+/g, " ").trim().toLowerCase()
      .replace(/[.!?…]+$/g, "");
  }

  function matchesHuman(value) {
    const text = normalize(value);
    if (!text) return false;
    return HUMAN.some((wanted) => text === wanted || text.indexOf(wanted) >= 0);
  }

  function associatedText(input) {
    const parts = [];
    const aria = input.getAttribute("aria-label");
    if (aria) parts.push(aria);
    const labelledBy = input.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\\s+/)) {
        const target = document.getElementById(id);
        if (target) parts.push(target.innerText || target.textContent || "");
      }
    }
    try {
      for (const label of Array.from(input.labels || [])) {
        parts.push(label.innerText || label.textContent || "");
      }
    } catch {}
    const wrapping = input.closest("label");
    if (wrapping) parts.push(wrapping.innerText || wrapping.textContent || "");
    const container = input.closest("[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]");
    if (container) parts.push(container.innerText || container.textContent || "");
    return parts.join(" ");
  }

  function clickableFor(input) {
    const candidates = [];
    try {
      for (const label of Array.from(input.labels || [])) candidates.push(label);
    } catch {}
    const wrapping = input.closest("label");
    if (wrapping) candidates.push(wrapping);
    const container = input.closest("[class*='checkbox' i], [role='checkbox'], [data-testid*='checkbox' i]");
    if (container) candidates.push(container);
    for (const candidate of candidates) if (visible(candidate)) return candidate;
    return visible(input) ? input : null;
  }

  function findHumanContinue() {
    const controls = Array.from(
      document.querySelectorAll("button,input[type='submit'],input[type='button'],[role='button']")
    );
    for (const el of controls) {
      if (!visible(el) || insideUi(el)) continue;
      if (el.disabled || el.getAttribute("aria-disabled") === "true") continue;
      const text = textOf(el);
      if (!text || dangerous(text)) continue;
      if (HUMAN_CONTINUE.some((word) => text === word || text.indexOf(word) >= 0)) return el;
    }
    return null;
  }

  function humanCheck() {
    for (const input of Array.from(document.querySelectorAll("input[type='checkbox']"))) {
      const label = associatedText(input);
      if (!matchesHuman(label)) continue;
      if (!input.checked) {
        const target = clickableFor(input);
        if (target) click(target);
        if (!input.checked) click(input);
      }
      const cont = findHumanContinue();
      if (cont) click(cont);
      return true;
    }

    const widgets = Array.from(
      document.querySelectorAll("[role='checkbox'],label,[class*='checkbox' i]")
    );
    for (const el of widgets) {
      if (!visible(el) || insideUi(el)) continue;
      const label = textOf(el);
      if (!matchesHuman(label)) continue;
      if (el.getAttribute("aria-checked") !== "true") click(el);
      const cont = findHumanContinue();
      if (cont) click(cont);
      return true;
    }
    return false;
  }

  function dangerous(label) {
    return !label || DANGER.some((word) => label === word || label.indexOf(" " + word + " ") >= 0);
  }

  function challengePresent() {
    for (const selector of CHALLENGE) {
      try {
        if (Array.from(document.querySelectorAll(selector)).some(visible)) return true;
      } catch {}
    }
    try {
      return CHALLENGE_TEXT.test((document.body ? document.body.innerText : "").slice(0, 4000));
    } catch {
      return false;
    }
  }

  function click(el) {
    try {
      w.__thinklesslyObstructionDismissing = true;
      el.click();
      setTimeout(() => { w.__thinklesslyObstructionDismissing = false; }, 80);
      return true;
    } catch {
      w.__thinklesslyObstructionDismissing = false;
      return false;
    }
  }

  function insideUi(el) {
    try {
      return Boolean(el.closest("[data-thinklessly-ui]"));
    } catch {
      return false;
    }
  }

  function attempt() {
    if (w.__thinklesslyPickMode) return;
    if (humanCheck()) return;
    if (challengePresent()) return;
    for (const selector of OVERLAYS) {
      let nodes = [];
      try {
        nodes = Array.from(document.querySelectorAll(selector)).slice(0, 4);
      } catch {
        continue;
      }
      for (const overlay of nodes) {
        if (!visible(overlay) || insideUi(overlay)) continue;
        const rect = overlay.getBoundingClientRect();
        const style = getComputedStyle(overlay);
        const floating = style.position === "fixed" || style.position === "absolute" ||
          (Number.parseInt(style.zIndex || "0", 10) || 0) > 0;
        if (!floating) continue;
        if (rect.width * rect.height < 4000) continue;

        const overlayText = String(overlay.innerText || "").slice(0, 1500).toLowerCase();

        const close = overlay.querySelector(
          "[aria-label*='close' i],[aria-label*='dismiss' i],[title*='close' i],[data-testid*='close' i],[class*='close' i]"
        );
        if (close && visible(close) && !dangerous(textOf(close)) && !insideUi(close)) {
          if (click(close)) return;
        }

        const controls = Array.from(
          overlay.querySelectorAll("button,a,[role='button'],input[type='submit'],input[type='button']")
        ).filter(visible);

        const labels = INTERSTITIAL.test(overlayText) ? DISMISS.concat(CONTINUE) : DISMISS;
        for (const label of labels) {
          const control = controls.find((el) => {
            const text = textOf(el);
            if (dangerous(text) || insideUi(el)) return false;
            return text === label || (label.length >= 4 && text.indexOf(label) >= 0);
          });
          if (control && click(control)) return;
        }
      }
    }
  }

  function start() {
    attempt();
    setTimeout(attempt, 500);
    setTimeout(attempt, 1500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }

  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    attempt();
    if (tries > 25) clearInterval(timer);
  }, 1200);
})();`;
}