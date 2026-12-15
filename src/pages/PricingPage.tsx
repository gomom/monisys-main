import { Check, Zap, Star, Building2, ArrowLeft, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { useNavigate } from "react-router-dom";
import { useState } from "react";

const ANNUAL_DISCOUNT = 0.2;

const plans = [
  {
    key: "starter",
    name: "Starter",
    price: 10,
    unit: "user / month",
    description: "Core employee monitoring for small teams.",
    icon: Zap,
    badge: null,
    features: [
      "Up to 10 devices",
      "Up to 5 seats",
      "Dashboard & User Management",
      "Activity Timeline",
      "App & Web Monitoring",
      "User Sessions",
      "Alerts",
      "Admin Panel & Devices",
      "Email support",
    ],
    cta: "Get Started",
    ctaVariant: "outline" as const,
    highlight: false,
  },
  {
    key: "pro",
    name: "Pro",
    price: 25,
    unit: "user / month",
    description: "Advanced analytics and compliance tools for growing teams.",
    icon: Star,
    badge: "Most Popular",
    features: [
      "Up to 50 devices",
      "Up to 25 seats",
      "Everything in Starter",
      "Productivity Analytics",
      "Screenshots",
      "Reports",
      "File Activity",
      "USB Activity",
      "System Overview & Docs",
      "Priority support",
    ],
    cta: "Get Started",
    ctaVariant: "default" as const,
    highlight: true,
  },
  {
    key: "enterprise",
    name: "Enterprise",
    price: null,
    unit: null,
    description: "Unlimited scale with full control and dedicated support.",
    icon: Building2,
    badge: "Custom",
    features: [
      "Unlimited devices",
      "Unlimited seats",
      "Everything in Pro",
      "License Management",
      "Multi-company support",
      "Custom integrations",
      "SLA & uptime guarantee",
      "Dedicated account manager",
      "On-premise deployment option",
    ],
    cta: "Request a Quote",
    ctaVariant: "outline" as const,
    highlight: false,
  },
];

export default function PricingPage() {
  const navigate = useNavigate();
  const [annual, setAnnual] = useState(false);

  const getDisplayPrice = (basePrice: number | null) => {
    if (basePrice === null) return null;
    return annual ? +(basePrice * (1 - ANNUAL_DISCOUNT)).toFixed(2) : basePrice;
  };

  const handleCta = (planKey: string) => {
    if (planKey === "enterprise") {
      window.location.href = "mailto:sales@example.com?subject=Enterprise%20Quote%20Request";
    } else {
      window.location.href = "mailto:sales@example.com?subject=Upgrade%20to%20" + planKey.charAt(0).toUpperCase() + planKey.slice(1);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <div className="border-b border-border bg-card/50 backdrop-blur-sm sticky top-0 z-10">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center gap-4">
          <button
            onClick={() => navigate(-1)}
            className="text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1.5 text-sm"
          >
            <ArrowLeft className="h-4 w-4" />
            Back
          </button>
          <div className="flex items-center gap-2 ml-auto">
            <span className="text-sm font-semibold text-foreground">Monitoring System</span>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-6 py-16 space-y-12">
        {/* Hero */}
        <div className="text-center space-y-4">
          <Badge variant="outline" className="text-xs px-3 py-1 border-primary/40 text-primary">
            Simple, Transparent Pricing
          </Badge>
          <h1 className="text-4xl font-bold text-foreground tracking-tight">
            Choose the right plan for your team
          </h1>
          <p className="text-muted-foreground text-lg max-w-xl mx-auto">
            All plans include a 7-day free trial. No credit card required to start.
          </p>

          {/* Billing toggle */}
          <div className="flex items-center justify-center gap-3 pt-2">
            <span className={`text-sm font-medium ${!annual ? "text-foreground" : "text-muted-foreground"}`}>
              Monthly
            </span>
            <Switch id="billing-toggle" checked={annual} onCheckedChange={setAnnual} />
            <div className="flex items-center gap-2">
              <span className={`text-sm font-medium ${annual ? "text-foreground" : "text-muted-foreground"}`}>
                Annual
              </span>
              <Badge className="text-[10px] px-2 py-0.5 bg-success/10 text-success border-0 font-semibold">
                Save 20%
              </Badge>
            </div>
          </div>
        </div>

        {/* Plans grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-stretch">
          {plans.map((plan) => {
            const Icon = plan.icon;
            const displayPrice = getDisplayPrice(plan.price);
            return (
              <div
                key={plan.key}
                className={`relative rounded-2xl border flex flex-col ${
                  plan.highlight
                    ? "border-primary bg-primary/5 shadow-lg shadow-primary/10"
                    : "border-border bg-card"
                }`}
              >
                {plan.badge && (
                  <div className="absolute -top-3 left-1/2 -translate-x-1/2">
                    <Badge
                      className={`text-xs px-3 py-0.5 ${
                        plan.highlight
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground border border-border"
                      }`}
                    >
                      {plan.badge}
                    </Badge>
                  </div>
                )}

                <div className="p-6 space-y-4 flex-1 flex flex-col">
                  <div className="flex items-center gap-3">
                    <div
                      className={`h-10 w-10 rounded-xl flex items-center justify-center ${
                        plan.highlight ? "bg-primary/20" : "bg-secondary"
                      }`}
                    >
                      <Icon className={`h-5 w-5 ${plan.highlight ? "text-primary" : "text-muted-foreground"}`} />
                    </div>
                    <p className="font-semibold text-foreground">{plan.name}</p>
                  </div>

                  <div className="py-2">
                    {displayPrice !== null ? (
                      <div className="flex items-end gap-1">
                        <span className="text-4xl font-bold text-foreground">${displayPrice}</span>
                        <span className="text-muted-foreground text-sm mb-1.5">
                          / user / {annual ? "mo*" : "month"}
                        </span>
                      </div>
                    ) : (
                      <span className="text-3xl font-bold text-foreground">Custom</span>
                    )}
                    {annual && displayPrice !== null && (
                      <p className="text-xs text-muted-foreground mt-0.5 line-through">
                        ${plan.price} / user / month
                      </p>
                    )}
                    <p className="text-sm text-muted-foreground mt-1">{plan.description}</p>
                  </div>

                  <ul className="space-y-2.5 flex-1">
                    {plan.features.map((f) => (
                      <li key={f} className="flex items-start gap-2 text-sm">
                        <Check
                          className={`h-4 w-4 mt-0.5 shrink-0 ${plan.highlight ? "text-primary" : "text-success"}`}
                        />
                        <span className="text-muted-foreground">{f}</span>
                      </li>
                    ))}
                  </ul>

                  <Button
                    variant={plan.ctaVariant}
                    className={`w-full mt-4 ${plan.highlight ? "bg-primary text-primary-foreground hover:bg-primary/90" : ""}`}
                    onClick={() => handleCta(plan.key)}
                  >
                    {plan.key === "enterprise" && <Mail className="h-4 w-4" />}
                    {plan.cta}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer notes */}
        <div className="text-center space-y-2 pt-4">
          {annual && (
            <p className="text-xs text-muted-foreground">* Billed annually. Monthly equivalent shown.</p>
          )}
          <p className="text-sm text-muted-foreground">
            All prices in USD.{" "}
            {!annual && (
              <>
                Switch to annual billing for a{" "}
                <button
                  onClick={() => setAnnual(true)}
                  className="text-foreground font-medium hover:text-primary transition-colors"
                >
                  20% discount
                </button>
                .
              </>
            )}
          </p>
          <p className="text-sm text-muted-foreground">
            Questions?{" "}
            <a href="mailto:sales@example.com" className="text-primary hover:underline">
              Contact sales →
            </a>
          </p>
        </div>
      </div>
    </div>
  );
}
