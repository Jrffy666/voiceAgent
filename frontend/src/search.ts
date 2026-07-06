import type { RegistrationSearch, VisitorRegistration } from "./types";

export function normalizePlate(value: string): string {
  return value.trim().toUpperCase().replace(/[\s-]+/g, "");
}

export function normalizePhone(value: string): string {
  return value.replace(/\D+/g, "");
}

export function hasSearch(search: RegistrationSearch): boolean {
  return Boolean(normalizePlate(search.plateNumber) || normalizePhone(search.phone));
}

export function matchesRegistrationSearch(registration: VisitorRegistration, search: RegistrationSearch): boolean {
  const plateNeedle = normalizePlate(search.plateNumber);
  const phoneNeedle = normalizePhone(search.phone);
  const plate = normalizePlate(registration.plate_number);
  const phone = normalizePhone(registration.phone);

  if (plateNeedle && !plate.includes(plateNeedle)) {
    return false;
  }
  if (phoneNeedle && !phone.includes(phoneNeedle)) {
    return false;
  }
  return true;
}

export function filterRegistrations(
  registrations: VisitorRegistration[],
  search: RegistrationSearch,
): VisitorRegistration[] {
  if (!hasSearch(search)) {
    return registrations;
  }
  return registrations.filter((registration) => matchesRegistrationSearch(registration, search));
}
