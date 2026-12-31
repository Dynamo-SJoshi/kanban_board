import type { Config } from "@netlify/functions";
import webpush from "web-push";
import { createClient } from "@supabase/supabase-js";

const PAGE_SIZE = 1000;

type CardReminderRow = {
  id: string;
  owner_id: string;
  title: string;
  due: string | null;
  description: string | null;
  classification: string | null;
};

type SubscriptionRow = {
  user_id: string;
  subscription: webpush.PushSubscription;
};

function getTodayInTimeZone(timeZone: string): string {
  // 'en-CA' produces YYYY-MM-DD deterministically across Node versions.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function isCardDone(card: CardReminderRow): boolean {
  if ((card.classification ?? "").trim() === "Done") return true;
  if (!card.description || typeof card.description !== "string") return false;

  const trimmed = card.description.trim();
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const progress = (parsed as Record<string, unknown>).progress;
      return typeof progress === "string" && progress.trim() === "Done";
    }
  } catch {
    return false;
  }
  return false;
}

export default async () => {
  const {
    SUPABASE_URL,
    VITE_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY,
    VITE_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY,
    VAPID_SUBJECT,
    REMINDER_TIMEZONE,
  } = process.env;

  const finalSupabaseUrl = SUPABASE_URL || VITE_SUPABASE_URL;

  if (
    !finalSupabaseUrl ||
    !SUPABASE_SERVICE_ROLE_KEY ||
    !VITE_VAPID_PUBLIC_KEY ||
    !VAPID_PRIVATE_KEY
  ) {
    console.error("Missing environment variables for scheduled function");
    return new Response("Missing env vars", { status: 500 });
  }

  const supabase = createClient(finalSupabaseUrl, SUPABASE_SERVICE_ROLE_KEY);

  webpush.setVapidDetails(
    VAPID_SUBJECT || "mailto:notifications@northstarboard.app",
    VITE_VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
  );

  try {
    // Use IST (matching the 9am, 1pm, 6pm, 12am IST cron schedule) instead of UTC,
    // so the 12:00 AM IST run evaluates the new day instead of yesterday.
    const today = getTodayInTimeZone(REMINDER_TIMEZONE || "Asia/Kolkata");

    // 1. Paginate past PostgREST's 1000-row cap to collect all due/overdue cards
    const allDueCards: CardReminderRow[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: page, error: cardsError } = await supabase
        .from("cards")
        .select("id, owner_id, title, due, description, classification")
        .not("due", "is", null)
        .lte("due", today)
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (cardsError) throw cardsError;
      if (!page || page.length === 0) break;
      allDueCards.push(...(page as CardReminderRow[]));
      if (page.length < PAGE_SIZE) break;
    }

    const activeOverdueByUser = new Map<string, number>();
    for (const card of allDueCards) {
      if (!isCardDone(card)) {
        activeOverdueByUser.set(
          card.owner_id,
          (activeOverdueByUser.get(card.owner_id) ?? 0) + 1
        );
      }
    }

    // 2. Paginate all push subscriptions
    const subscriptions: SubscriptionRow[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: page, error: subsError } = await supabase
        .from("push_subscriptions")
        .select("user_id, subscription")
        .order("user_id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

      if (subsError) throw subsError;
      if (!page || page.length === 0) break;
      subscriptions.push(...(page as SubscriptionRow[]));
      if (page.length < PAGE_SIZE) break;
    }

    if (subscriptions.length === 0) {
      return new Response("No users subscribed", { status: 200 });
    }

    let successCount = 0;

    for (const subRecord of subscriptions) {
      const userTasksCount = activeOverdueByUser.get(subRecord.user_id) ?? 0;

      const payload =
        userTasksCount > 0
          ? JSON.stringify({
              title: "Northstar Board",
              body: `Your goals are calling! You have ${userTasksCount} task${userTasksCount > 1 ? "s" : ""} due today or overdue. Check your board to keep the momentum going!`,
              icon: "/favicon.webp",
            })
          : JSON.stringify({
              title: "Northstar Board",
              body: "All caught up! Did you forget to add any new tasks to your board?",
              icon: "/favicon.webp",
            });

      try {
        await webpush.sendNotification(subRecord.subscription, payload);
        successCount++;
      } catch (err: unknown) {
        const statusCode =
          typeof err === "object" &&
          err !== null &&
          "statusCode" in err &&
          typeof (err as { statusCode: unknown }).statusCode === "number"
            ? (err as { statusCode: number }).statusCode
            : undefined;

        if (statusCode === 404 || statusCode === 410) {
          console.log(`Subscription for user ${subRecord.user_id} expired. Cleaning up.`);
          await supabase
            .from("push_subscriptions")
            .delete()
            .eq("user_id", subRecord.user_id);
        } else {
          console.error("Error sending push to", subRecord.user_id, err);
        }
      }
    }

    console.log(`Successfully sent ${successCount} notifications (date=${today}).`);
    return new Response(`OK - Sent ${successCount}`, { status: 200 });
  } catch (error) {
    console.error("Scheduled function error:", error);
    return new Response("Error executing cron", { status: 500 });
  }
};

// Runs 4 times a day (9am, 1pm, 6pm, 12am IST = 03:30, 07:30, 12:30, 18:30 UTC).
export const config: Config = {
  schedule: "30 3,7,12,18 * * *",
};
