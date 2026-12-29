export function resolveSaleOrderDueDate(
  baseDate: Date | string | null | undefined,
  creditDays: number | string | null | undefined,
): Date | null {
  if (baseDate == null || creditDays == null || creditDays === '') {
    return null;
  }

  const days = Number(creditDays);
  if (!Number.isInteger(days) || days < 0) {
    return null;
  }

  const dueDate = new Date(baseDate);
  if (Number.isNaN(dueDate.getTime())) {
    return null;
  }

  dueDate.setDate(dueDate.getDate() + days);
  return dueDate;
}
