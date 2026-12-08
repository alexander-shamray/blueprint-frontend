/** The form's five controls, which are `AddressDto`'s five members. */
export const ADDRESS_FIELDS = ['line1', 'line2', 'city', 'postalCode', 'country'] as const;

export type AddressField = (typeof ADDRESS_FIELDS)[number];

export interface AddressErrors {
  /** Messages the page can put under the control they concern. */
  readonly byField: Readonly<Partial<Record<AddressField, readonly string[]>>>;
  /** Everything else, keyed as sent, for the banner. */
  readonly rest: Readonly<Record<string, readonly string[]>>;
}

/**
 * A 400's `errors`, split by whether a control of the form owns the key. The key
 * is the validator's path to the member: `ShippingAddress.Line1` for an order
 * (`PlaceOrderValidator.cs`), a bare `Line1` for `SavedAddress.cs`.
 */
export function splitAddressErrors(
  errors: Readonly<Record<string, readonly string[]>> | undefined,
  prefix = 'ShippingAddress.',
): AddressErrors {
  const byField: Partial<Record<AddressField, readonly string[]>> = {};
  // No prototype, so a key the server sent as `__proto__` is an own key like
  // any other rather than a call to the inherited setter that drops it.
  const rest: Record<string, readonly string[]> = Object.create(null);

  for (const [key, messages] of Object.entries(errors ?? {})) {
    // The whole key and not its last segment: a `Line1` of some other member is
    // not this form's to show.
    const field = ADDRESS_FIELDS.find(
      (f) => key.toLowerCase() === `${prefix}${f}`.toLowerCase(),
    );
    if (field) byField[field] = [...(byField[field] ?? []), ...messages];
    else rest[key] = messages;
  }

  return { byField, rest };
}
