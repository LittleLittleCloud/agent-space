import { raw } from "hono/html";
import type { FC } from "hono/jsx";

import { type Locale } from "../../i18n";
import { localizedPath } from "../../seo";
import { safeJson } from "../../ui";
import { brandOf, site } from "..";
import { machineSiteMessages } from "./messages";

/**
 * schema.org data about Machine Space itself, for search engines. Only the Free plan has a price here:
 * what Pro costs is known to billing alone (Payments.pro).
 */
export const SoftwareData: FC<{ locale: Locale }> = ({ locale }) => (
  <script type="application/ld+json">
    {raw(
      safeJson({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: brandOf(locale, site),
        description: machineSiteMessages[locale].description,
        url: site.origin + localizedPath("/", locale),
        applicationCategory: "DeveloperApplication",
        operatingSystem: "macOS, Linux, Windows",
        offers: { "@type": "Offer", name: "Free", price: "0", priceCurrency: "USD", url: site.origin + localizedPath("/pricing", locale) },
      }),
    )}
  </script>
);
