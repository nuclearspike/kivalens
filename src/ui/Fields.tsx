import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { cx } from './types'

/**
 * A column of labelled controls: the criteria tabs, the Partners page's filters.
 *
 * A label sits beside its control where the panel itself is wide enough to seat
 * both, and above it where it is not; either way a label wraps between words and
 * is never cut off or run under its control, whatever the language. The rules are
 * in src/styles/base/_forms.scss (Fields), which says how the width is judged.
 *
 * Every row of a filter panel is a <Field> inside one <Fields>, so the rows share
 * a label column and a newly added row is laid out without anyone remembering to.
 * A wrapper between the two (a greyed section, a keyed group) passes the columns
 * on with the class `kl-field-group`; rows boxed off inside the panel (a card) are
 * a <FieldRows> of their own.
 *
 * The panel takes its width from what holds it and never from its rows (that is what
 * lets it be measured), so it belongs in a column or a dialog that has a width of its
 * own. In something sized by its content it would be given no width at all.
 */
export function Fields({
  size,
  className,
  children,
  ...rest
}: ComponentPropsWithoutRef<'div'> & {
  /** `sm`: labels and their notes one step smaller, for a panel that is itself narrow. */
  size?: 'sm'
}) {
  return (
    <div className={cx('kl-fields', size && `kl-fields-${size}`, className)} {...rest}>
      <FieldRows>{children}</FieldRows>
    </div>
  )
}

/**
 * A set of rows with a label column of their own. Fields draws one inside the panel
 * it measures. A second set further in (the balancers in their card, on the Portfolio
 * tab) is laid out by that same panel's width, so both sets stack or sit beside their
 * controls together; a panel of its own inside the card would be narrower than the
 * one around it, and would stack while the row above it did not.
 */
export function FieldRows({ className, ...rest }: ComponentPropsWithoutRef<'div'>) {
  return <div className={cx('kl-fields-rows', className)} {...rest} />
}

type FieldProps = Omit<ComponentPropsWithoutRef<'div'>, 'label'> & {
  /** The label element itself (a Form.Label, a checkbox with its words). */
  label: ReactNode
  /** Short text that belongs with the label, such as the span a range is set to. */
  note?: ReactNode
  /** A line the whole width of the row, under the label and the control. */
  below?: ReactNode
  /** `range`: the control is a slider, which sits a little lower beside its label. */
  kind?: 'range'
}

/** One labelled control. Works alone too, where it stacks. */
export function Field({ label, note, below, kind, className, children, ...rest }: FieldProps) {
  return (
    <div className={cx('kl-field', kind && `kl-field-${kind}`, className)} {...rest}>
      <div className="kl-field-label">
        <div className="kl-field-name">{label}</div>
        {note != null && note !== false && <div className="kl-field-note">{note}</div>}
      </div>
      <div className="kl-field-control">{children}</div>
      {below != null && below !== false && <div className="kl-field-below">{below}</div>}
    </div>
  )
}
