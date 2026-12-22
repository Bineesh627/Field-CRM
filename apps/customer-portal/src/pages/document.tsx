/** Lines and totals, shown the same way on a quotation and an invoice. The server works out every figure. */
import type { PortalLine, TaxAmount } from '@core-field/shared-types';
import { usePortal } from '../context.js';
import { Card } from '../ui.js';

interface Figures {
  currency: string;
  subtotal: string;
  tax: string;
  roundingAdjustment: string;
  total: string;
  priceIncludesTax: boolean;
  lines: PortalLine[];
  taxes?: TaxAmount[];
}

/** 2.500 is shown as 2.5, and 3.000 as 3. */
const plain = (value: string) => (value.includes('.') ? value.replace(/\.?0+$/, '') : value);

export function DocumentLines({ document: doc }: { document: Figures }) {
  const { t, money } = usePortal();
  const amount = (value: string) => <bdi dir="ltr">{money(value, doc.currency)}</bdi>;
  return (
    <Card title={t('invoice.lines')}>
      <ul className="plain">
        {doc.lines.map((line, i) => (
          <li key={i}>
            <div className="row"><span dir="auto">{line.description}</span><strong>{amount(line.gross)}</strong></div>
            <div className="hint">
              <bdi dir="ltr">{plain(line.quantity)} × {money(line.unitPrice, doc.currency)}</bdi>
              {Number(line.discountAmount) !== 0 && <> · {t('doc.discount')}: {amount(line.discountAmount)}</>}
              {line.taxName && <> · <bdi>{line.taxName}</bdi>: {amount(line.tax)}</>}
            </div>
          </li>
        ))}
      </ul>
      <dl className="facts totals">
        <dt>{t('invoice.subtotal')}</dt><dd>{amount(doc.subtotal)}</dd>
        {doc.taxes?.length
          ? doc.taxes.map((tax) => (
            <div key={`${tax.name}${tax.ratePercent}`} className="pair">
              <dt><bdi>{tax.name}</bdi> <bdi dir="ltr">{plain(tax.ratePercent)}%</bdi></dt><dd>{amount(tax.amount)}</dd>
            </div>
          ))
          : <><dt>{t('invoice.tax')}</dt><dd>{amount(doc.tax)}</dd></>}
        {Number(doc.roundingAdjustment) !== 0 && <><dt>{t('invoice.rounding')}</dt><dd>{amount(doc.roundingAdjustment)}</dd></>}
        <dt>{t('invoice.total')}</dt><dd><strong>{amount(doc.total)}</strong></dd>
      </dl>
      {doc.priceIncludesTax && <p className="hint">{t('doc.taxIncluded')}</p>}
    </Card>
  );
}
