/** Cloudflare Turnstile site key (public). Override with VITE_TURNSTILE_SITE_KEY. */
export const TURNSTILE_SITE_KEY: string =
  import.meta.env.VITE_TURNSTILE_SITE_KEY || "0x4AAAAAAGx8BTsQlQ-Iq2rJ";

/** Request-body field read (and removed) by the backend verify_turnstile helper. */
export const TURNSTILE_TOKEN_FIELD = "turnstile_token";

/** One fixed action per protected flow; the backend requires the same string. */
export const TURNSTILE_ACTIONS = {
  signIn: "sign_in",
  signUp: "sign_up",
  signUpCode: "sign_up_code",
  portalSignIn: "portal_sign_in",
  portalSignUp: "portal_sign_up",
  portalAccessLink: "portal_access_link",
  storefrontInquiry: "storefront_inquiry",
  bookMeeting: "book_meeting",
  tripFeedback: "trip_feedback",
  clientUpdate: "client_update",
  groupSignup: "group_signup",
  groupResortSelection: "group_resort_selection",
  groupProposalSelection: "group_proposal_selection",
  groupBooking: "group_booking",
  itineraryChoice: "itinerary_choice",
  budgetResponse: "budget_response",
} as const;

export type TurnstileAction = (typeof TURNSTILE_ACTIONS)[keyof typeof TURNSTILE_ACTIONS];

export const TURNSTILE_BLOCKED_MESSAGE =
  "The security check couldn't load. Turn off any ad or content blocker for this page, then try again.";
export const TURNSTILE_FAILED_MESSAGE =
  "The security check didn't pass. Please try again.";

interface TurnstileRenderOptions {
  sitekey: string;
  action: string;
  "response-field": boolean;
  size?: "normal" | "flexible" | "compact";
  theme?: "auto" | "light" | "dark";
  callback: (token: string) => void;
  "expired-callback": () => void;
  "timeout-callback": () => void;
  "error-callback": (code?: string) => boolean | void;
}

export interface TurnstileApi {
  render: (container: HTMLElement, options: TurnstileRenderOptions) => string | undefined;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<TurnstileApi> | null = null;

/** Load the Turnstile script once (explicit rendering); a failed load can be retried. */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.turnstile) resolve(window.turnstile);
        else reject(new Error("Turnstile unavailable"));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("Turnstile blocked"));
      };
      document.head.appendChild(script);
    }).catch((error) => {
      scriptPromise = null;
      throw error;
    });
  }
  return scriptPromise;
}

export const TURNSTILE_REQUIRED_MESSAGE = "Please complete the security check first.";

/** True when an Auth or backend error is the bot check failing (not bad credentials). */
export function isCaptchaError(message?: string | null): boolean {
  return /captcha|turnstile|not a robot/i.test(message ?? "");
}
