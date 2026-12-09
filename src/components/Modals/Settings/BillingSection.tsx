"use client";

import axios from "axios";
import { ReactNode, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { notifyError } from "@/lib/errors/userError";
import { useRouter } from "next/navigation";
import { convertTimestampToFormattedDate } from "@/utils/helperFunctions/helperFunctions";
import {
  BillingActionRow,
  BillingRow,
  settingsActionButtonClass as actionButtonClass,
} from "./SettingsBillingRow";
import SettingsCard from "./SettingsCard";
import SettingsSectionShell from "./SettingsSectionShell";
import { getSettingsPath } from "./settingsNavigation";
import { useSettingsTeam } from "./useSettingsTeam";
import { useFlag } from "@/hooks/useFlag";
import { HTPR_7980_STRIPE_PORTAL_BILLING_FLAG } from "@/lib/flags/definitions/htpr-7980-stripe-portal-billing";
import { HTPR_9529_COMPED_BILLING_ROWS_FLAG } from "@/lib/flags/definitions/htpr-9529-comped-billing-rows";
import {
  legacyBillingDisplay,
  settingsBillingDisplay,
} from "@/lib/settingsBillingDisplay";
import { settingsBillingSummary } from "@/lib/settingsBillingSummary";
import { storeSubscriptionPlans } from "@/lib/subscriptionPlans";
import OptionPickerModal from "@/components/Modals/OptionPicker";
import { useRecoilValue } from "@/lib/state";
import { currentUserAtom } from "@/store";

type SettingsBillingInvoice = {
  amountPaid: number | null;
  cardBrand: string | null;
  cardLast4: string | null;
  created: number;
  currency: string | null;
  hostedInvoiceUrl: string | null;
  id: string;
  paymentMethodType: string | null;
  status: string | null;
};

type SettingsBillingData = {
  customerEmail: string | null;
  invoices: SettingsBillingInvoice[];
  upcomingInvoice: {
    amountDue: number;
    subtotal: number;
    discountTotal: number;
    created: number;
    currency: string;
    nextPaymentAttempt: number | null;
    periodEnd: number | null;
  } | null;
};

const BillingSection = () => {
  const router = useRouter();
  const portalBillingEnabled = useFlag(HTPR_7980_STRIPE_PORTAL_BILLING_FLAG);
  const compedBillingRows = useFlag(HTPR_9529_COMPED_BILLING_ROWS_FLAG);
  const currentUser = useRecoilValue(currentUserAtom);
  const [choosingPlan, setChoosingPlan] = useState(false);
  const [openingCheckout, setOpeningCheckout] = useState(false);
  const { billing, ownerAndMembers, project, refetchTeam, team } =
    useSettingsTeam();
  const [confirmCancelSubscription, setConfirmCancelSubscription] =
    useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [portalAvailable, setPortalAvailable] = useState(false);
  const [billingData, setBillingData] = useState<SettingsBillingData | null>(
    null
  );
  const [billingError, setBillingError] = useState<string | null>(null);
  const [billingLoading, setBillingLoading] = useState(false);
  const [showCostBreakdown, setShowCostBreakdown] = useState(false);
  const [isEditingBillingEmail, setIsEditingBillingEmail] = useState(false);
  const [billingEmailDraft, setBillingEmailDraft] = useState("");
  const [savingBillingEmail, setSavingBillingEmail] = useState(false);

  const summary = portalBillingEnabled && team ? settingsBillingSummary(team) : null;
  const showBillingCard = portalBillingEnabled &&
    (portalAvailable || Boolean(summary?.canUpgrade && !team?.stripe_customer_id));
  const isOwner = Boolean(currentUser?.id && ownerAndMembers.owner?.id === currentUser.id);
  const checkoutOptions = storeSubscriptionPlans
    .filter((plan) => plan.id === "BYOK" || plan.id === "Pro")
    .flatMap((plan) => plan.types.map((type) => ({
      id: type.stripePriceId ?? "",
      label: `${plan.name} · ${type.title} · ${type.price} ${type.description}`,
    }))).filter((option) => option.id.startsWith("price_"));
  const display = compedBillingRows
    ? settingsBillingDisplay(team, billing)
    : legacyBillingDisplay(billing);
  const planLabel = display.plan;
  const billingCycle = display.billingCycle;
  const usedSeats =
    (ownerAndMembers.owner ? 1 : 0) + ownerAndMembers.members.length;
  const hasPaidPlan = Boolean(team?.activeSubscriptionPlanId);
  const latestInvoice = billingData?.invoices[0] ?? null;
  const upcomingInvoice = billingData?.upcomingInvoice ?? null;
  const paymentMethod = formatPaymentMethod(latestInvoice);
  const compedRenewalDate = display.compedUntil
    ? formatTimestamp(display.compedUntil.getTime() / 1000)
    : null;
  const subscriptionRows = hasPaidPlan
    ? {
        fullPrice: billingLoading
          ? "Loading"
          : formatMoney(upcomingInvoice?.subtotal, upcomingInvoice?.currency),
        nextInvoice: billingLoading
          ? "Loading"
          : formatTimestamp(
              upcomingInvoice?.nextPaymentAttempt ?? upcomingInvoice?.created
            ),
        renewal: billingLoading
          ? "Loading"
          : formatTimestamp(
              upcomingInvoice?.periodEnd ??
                upcomingInvoice?.nextPaymentAttempt ??
                upcomingInvoice?.created
            ),
        total: billingLoading
          ? "Loading"
          : formatMoney(upcomingInvoice?.amountDue, upcomingInvoice?.currency),
      }
    : {
        fullPrice: "Free Plan",
        nextInvoice: "Free Plan",
        renewal: "Free Plan",
        total: "Free Plan",
      };
  const nextInvoiceDate = display.comped
    ? "Not billed"
    : subscriptionRows.nextInvoice;
  const renewalDate = display.comped
    ? compedRenewalDate ?? "—"
    : subscriptionRows.renewal;
  const invoiceTotal = display.comped ? "—" : subscriptionRows.total;
  const fullPrice = display.comped ? "—" : subscriptionRows.fullPrice;
  const discountAmount = upcomingInvoice?.discountTotal ?? 0;
  const hasDiscount = !display.comped && discountAmount > 0;
  const perSeatAmount =
    upcomingInvoice && usedSeats > 0
      ? upcomingInvoice.subtotal / usedSeats
      : null;

  useEffect(() => {
    let cancelled = false;

    if (showBillingCard || !team?.id || !team.stripe_customer_id) {
      setBillingData(null);
      setBillingError(null);
      setBillingLoading(false);
      return;
    }

    (async () => {
      setBillingLoading(true);
      setBillingError(null);
      try {
        const response = await axios.get<SettingsBillingData>(
          "/api/settings/billing",
          { params: { teamId: team.id, projectId: project?.id } }
        );
        if (!cancelled) setBillingData(response.data);
      } catch (error) {
        console.error(error);
        if (!cancelled) {
          setBillingData(null);
          setBillingError("Billing details unavailable");
        }
      } finally {
        if (!cancelled) setBillingLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [team?.id, team?.stripe_customer_id, project?.id, showBillingCard]);

  useEffect(() => {
    let cancelled = false;
    setPortalAvailable(false);
    if (!portalBillingEnabled) return;

    (async () => {
      try {
        const response = await axios.get<{ available: boolean }>("/api/stripe/billing-portal");
        if (!cancelled) setPortalAvailable(response.data.available === true);
      } catch {
        if (!cancelled) setPortalAvailable(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [portalBillingEnabled]);

  const saveBillingEmail = async () => {
    const email = billingEmailDraft.trim();
    if (!team?.id || !email) return;

    setSavingBillingEmail(true);
    try {
      const response = await axios.post<{ billingEmail: string }>(
        "/api/settings/billing",
        { billingEmail: email, projectId: project?.id, teamId: team.id }
      );
      setBillingData((previous) =>
        previous ? { ...previous, customerEmail: response.data.billingEmail } : previous
      );
      setIsEditingBillingEmail(false);
      toast.success("Invoicing email updated");
    } catch (error) {
      console.error(error);
      notifyError(error, { action: "update-invoicing-email", fallback: "Could not update invoicing email" });
    } finally {
      setSavingBillingEmail(false);
    }
  };

  const manageSubscription = () => {
    router.push(getSettingsPath("plans"));
  };

  const openBillingPortal = async () => {
    if (!team?.id) {
      notifyError(new Error("No billing account"), { action: "open-billing-portal", fallback: "No billing account", bucket: "user" });
      return;
    }

    setOpeningPortal(true);
    try {
      const response = await axios.post<{ url: string }>(
        "/api/stripe/billing-portal",
        { teamId: team.id, ...(showBillingCard ? { intent: "settings-billing-portal" } : {}) }
      );
      window.location.assign(response.data.url);
    } catch (error) {
      console.error(error);
      setPortalAvailable(false);
      notifyError(error, { action: "open-billing-portal", fallback: "Could not open billing portal" });
    } finally {
      setOpeningPortal(false);
    }
  };

  const openCheckout = async (priceId: string) => {
    setChoosingPlan(false);
    if (!team?.id || !isOwner || openingCheckout || !summary?.canUpgrade) return;
    setOpeningCheckout(true);
    try {
      const selectedTeam = await refetchTeam();
      if (!selectedTeam || !settingsBillingSummary(selectedTeam).canUpgrade) {
        notifyError(new Error("This team already has a plan. Use Manage billing."), { action: "open-checkout", fallback: "This team already has a plan. Use Manage billing.", bucket: "user" });
        return;
      }
      if (!selectedTeam.stripe_customer_id) {
        await axios.post("/api/stripe/ensure-customer", { teamId: selectedTeam.id });
        await refetchTeam();
      }
      const response = await axios.post<{ url: string }>("/api/stripe/session/checkout", {
        intent: "settings-billing-upgrade",
        teamId: selectedTeam.id,
        priceId,
        mode: "Normal",
        returnUrl: new URL(getSettingsPath("billing"), window.location.origin).href,
        cancelUrl: new URL(getSettingsPath("billing"), window.location.origin).href,
      });
      window.location.assign(response.data.url);
    } catch (error) {
      notifyError(error, { action: "open-checkout", fallback: "Could not open checkout" });
    } finally {
      setOpeningCheckout(false);
    }
  };

  const confirmCancel = async () => {
    if (!team?.stripe_customer_id) return;

    setConfirmingCancel(true);
    try {
      const response = await axios.post("/api/stripe/cancelSubscription", {
        stripe_customer_id: team.stripe_customer_id,
      });
      setConfirmCancelSubscription(false);
      await refetchTeam();
      router.refresh();
      if (response.status === 200) toast("Successfully switched to Free Plan");
    } catch (error) {
      console.error(error);
      notifyError(error, { action: "cancel-subscription", fallback: "Could not cancel subscription" });
    } finally {
      setConfirmingCancel(false);
    }
  };

  if (showBillingCard) {
    return (
      <SettingsSectionShell title="Billing">
        <SettingsCard title="Plan">
          <BillingRow label="Plan" value={summary?.plan ?? "Loading"} />
          <BillingRow label="Price" value={summary?.price ?? "Loading"} />
          <BillingRow label="Status" value={summary?.status ?? "Loading"} />
          {summary?.canUpgrade && <BillingActionRow label="Upgrade" action={
            <button className={actionButtonClass} type="button"
              disabled={!isOwner || openingCheckout} onClick={() => setChoosingPlan(true)}>
              {openingCheckout ? "Opening checkout…" : "Upgrade"}
            </button>
          } />}
          {portalAvailable && team?.stripe_customer_id && <BillingActionRow label="Manage billing" action={
            <button className={actionButtonClass} type="button"
              disabled={!isOwner || openingPortal} onClick={openBillingPortal}>
              {openingPortal ? "Opening billing…" : "Manage billing"}
            </button>
          } />}
          {!isOwner && team && <BillingRow label="Billing access" value="Team owner only" />}
        </SettingsCard>
        {choosingPlan && isOwner && summary?.canUpgrade && <OptionPickerModal
          header="Upgrade" options={checkoutOptions}
          onClose={() => setChoosingPlan(false)}
          onSelect={(option) => {
            if (typeof option.id === "string") void openCheckout(option.id);
          }}
        />}
      </SettingsSectionShell>
    );
  }

  return (
    <SettingsSectionShell title="Billing">
      <SettingsCard title="Plan">
        <BillingRow label="Plan" value={planLabel} />
        <BillingRow
          label="Seats"
          value={`${usedSeats} of ${team?.totalSeats ?? 0} seats used`}
        />
        <BillingRow label="Billing cycle" value={billingCycle} />
        {hasPaidPlan && (
          <BillingRow
            label="Price"
            value={
              billingLoading
                ? "Loading"
                : `${fullPrice}${
                    upcomingInvoice ? ` / ${billingCycle}` : ""
                  }`
            }
          />
        )}
        <BillingRow label="Renewal" value={renewalDate} />
        <BillingActionRow
          action={
            <button
              className={actionButtonClass}
              disabled={!team}
              onClick={manageSubscription}
              type="button"
            >
              Manage
            </button>
          }
          label="Manage subscription"
        />
        {team?.activeSubscriptionPlanId && (
          <BillingActionRow
            action={
              <button
                className={actionButtonClass}
                onClick={() => setConfirmCancelSubscription(true)}
                type="button"
              >
                Cancel
              </button>
            }
            label="Cancel plan"
          />
        )}
        {confirmCancelSubscription && (
          <div className="mt-2 flex flex-col gap-3 border-t border-border-light-gray-thin px-2 pt-4 text-dense text-white-black">
            {confirmingCancel ? (
              <p className="font-medium text-text-light-gray">
                Switching to the Free Plan. Please wait.
              </p>
            ) : (
              <>
                <div className="flex flex-col gap-1">
                  <p className="font-semibold">Are you sure you want to cancel?</p>
                  <p className="font-medium text-text-light-gray">
                    This will cancel your current plan immediately and switch
                    this team to the Free Plan.
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    className={actionButtonClass}
                    onClick={() => setConfirmCancelSubscription(false)}
                    type="button"
                  >
                    Keep plan
                  </button>
                  <button
                    className={actionButtonClass}
                    onClick={confirmCancel}
                    type="button"
                  >
                    Confirm
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Payment">
        <BillingActionRow
          action={
            <button
              className={actionButtonClass}
              disabled={openingPortal}
              onClick={openBillingPortal}
              type="button"
            >
              {openingPortal ? "Opening" : "Update"}
            </button>
          }
          label={billingLoading ? "Loading payment method" : paymentMethod}
        />
        {isEditingBillingEmail ? (
          <div className="flex items-center justify-between gap-3 rounded-[5px] px-2 py-2 hover:bg-hover-active">
            <span className="shrink-0 text-dense font-semibold text-white-black">
              Invoicing email
            </span>
            <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <input
                autoFocus
                className="h-8 min-w-0 flex-1 rounded-[8px] border border-border-light-gray-thin bg-modalBackground px-2 text-dense font-medium text-white-black outline-none placeholder:text-text-light-gray focus:bg-active-modal-element"
                onChange={(event) => setBillingEmailDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") saveBillingEmail();
                  if (event.key === "Escape") setIsEditingBillingEmail(false);
                }}
                placeholder="invoices@company.com"
                type="email"
                value={billingEmailDraft}
              />
              <button
                className={actionButtonClass}
                disabled={savingBillingEmail}
                onClick={saveBillingEmail}
                type="button"
              >
                Save
              </button>
              <button
                className={actionButtonClass}
                onClick={() => setIsEditingBillingEmail(false)}
                type="button"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <BillingActionRow
            action={
              <div className="flex min-w-0 items-center justify-end gap-2">
                <span className="min-w-0 truncate text-right text-dense font-medium text-text-light-gray">
                  {billingData?.customerEmail ?? "Not set"}
                </span>
                <button
                  className={actionButtonClass}
                  disabled={!team?.stripe_customer_id}
                  onClick={() => {
                    setBillingEmailDraft(billingData?.customerEmail ?? "");
                    setIsEditingBillingEmail(true);
                  }}
                  type="button"
                >
                  Edit
                </button>
              </div>
            }
            label="Invoicing email"
          />
        )}
        {billingError && <EmptyState>{billingError}</EmptyState>}
      </SettingsCard>

      <SettingsCard title="Next Invoice">
        <BillingRow label="Next invoice" value={nextInvoiceDate} />
        <BillingRow label="Active seats today" value={String(usedSeats)} />
        {hasDiscount && (
          <>
            <BillingRow label="Full price" value={fullPrice} />
            <BillingRow
              label="Discount"
              value={`- ${formatMoney(discountAmount, upcomingInvoice?.currency)}`}
            />
          </>
        )}
        <BillingActionRow
          action={
            <div className="flex min-w-0 items-center justify-end gap-2">
              <span className="min-w-0 truncate text-right text-dense font-medium text-text-light-gray">
                {invoiceTotal}
              </span>
              {!display.comped && upcomingInvoice && (
                <button
                  className={actionButtonClass}
                  onClick={() => setShowCostBreakdown((previous) => !previous)}
                  type="button"
                >
                  {showCostBreakdown ? "Hide breakdown" : "Cost breakdown"}
                </button>
              )}
            </div>
          }
          label={hasDiscount ? "Amount due" : "Invoice total"}
        />
        {showCostBreakdown &&
          !display.comped &&
          upcomingInvoice &&
          perSeatAmount !== null && (
            <p className="px-2 py-2 text-dense font-medium text-text-light-gray">
              {formatMoney(perSeatAmount, upcomingInvoice.currency)} × {usedSeats} seats
            </p>
          )}
      </SettingsCard>

      <SettingsCard title="Invoices">
        {billingLoading ? (
          <EmptyState>Loading invoices</EmptyState>
        ) : billingData?.invoices.length ? (
          <InvoiceTable invoices={billingData.invoices} />
        ) : display.comped ? (
          <EmptyState>No invoices needed on a comped plan</EmptyState>
        ) : (
          <EmptyState>No invoices found</EmptyState>
        )}
      </SettingsCard>
    </SettingsSectionShell>
  );
};

const formatMoney = (
  amountCents: number | null | undefined,
  currency: string | null | undefined
) => {
  if (typeof amountCents !== "number" || !currency) return "—";
  return new Intl.NumberFormat("en-US", {
    currency: currency.toUpperCase(),
    style: "currency",
  }).format(amountCents / 100);
};

const formatPaymentMethod = (invoice: SettingsBillingInvoice | null) => {
  if (invoice?.cardBrand && invoice.cardLast4) {
    const brand =
      invoice.cardBrand.slice(0, 1).toUpperCase() + invoice.cardBrand.slice(1);
    return `${brand} ending in ${invoice.cardLast4}`;
  }
  return "Link by Stripe";
};

const formatTimestamp = (timestamp: number | null | undefined) =>
  timestamp ? convertTimestampToFormattedDate(timestamp) : "Free Plan";

const formatStatus = (status: string | null) =>
  status ? status.slice(0, 1).toUpperCase() + status.slice(1) : "—";

const InvoiceTable = ({ invoices }: { invoices: SettingsBillingInvoice[] }) => (
  <div className="min-w-0 overflow-x-auto">
    <table className="w-full min-w-[520px] border-collapse text-left text-dense">
      <thead>
        <tr className="border-b border-border-light-gray-thin text-text-light-gray">
          <th className="px-2 py-2 font-medium">Date</th>
          <th className="px-2 py-2 font-medium">Total</th>
          <th className="px-2 py-2 font-medium">Status</th>
          <th className="px-2 py-2 text-right font-medium">View</th>
        </tr>
      </thead>
      <tbody>
        {invoices.map((invoice) => (
          <tr
            className="border-b border-border-light-gray-thin last:border-b-0 hover:bg-hover-active"
            key={invoice.id}
          >
            <td className="px-2 py-2 font-semibold text-white-black">
              {formatTimestamp(invoice.created)}
            </td>
            <td className="px-2 py-2 font-medium text-text-light-gray">
              {formatMoney(invoice.amountPaid, invoice.currency)}
            </td>
            <td className="px-2 py-2 font-medium text-text-light-gray">
              {formatStatus(invoice.status)}
            </td>
            <td className="px-2 py-2 text-right">
              {invoice.hostedInvoiceUrl ? (
                <a
                  className={actionButtonClass}
                  href={invoice.hostedInvoiceUrl}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  View
                </a>
              ) : (
                <span className="font-medium text-text-light-gray">—</span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

const EmptyState = ({ children }: { children: ReactNode }) => (
  <p className="px-2 py-2 text-dense font-medium text-text-light-gray">
    {children}
  </p>
);

export default BillingSection;
