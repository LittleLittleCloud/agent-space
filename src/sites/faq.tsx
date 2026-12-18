import type { FC } from "hono/jsx";
import { raw } from "hono/html";

import { safeJson } from "../ui";

export type FaqItem = [question: string, answer: string];

/**
 * A front page's FAQ: visible question-and-answer pairs, plus the same pairs as schema.org FAQPage
 * data so search engines can read them. The two must say the same thing.
 */
export const Faq: FC<{ title: string; items: FaqItem[] }> = ({ title, items }) => (
  <section class="faq" aria-labelledby="faq-title">
    <h2 id="faq-title">{title}</h2>
    {items.map(([question, answer]) => (
      <details class="faq-item">
        <summary>{question}</summary>
        <p>{answer}</p>
      </details>
    ))}
    <script type="application/ld+json">
      {raw(
        safeJson({
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: items.map(([question, answer]) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } })),
        }),
      )}
    </script>
  </section>
);
