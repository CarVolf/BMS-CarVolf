/*
 * The set reasons offered wherever a form asks for one (ReasonSelect in each app). The label is what
 * is saved, in the activity log or on the record. Every list also gets "Other", which opens a box
 * for the person's own words, so the server still accepts any text. Reasons that reports count have
 * their own keyed lists in checklists.ts (RWR, reopen).
 */
export const REASONS = {
  featureOn: ["Garage asked for it", "Agreed with the owner", "Trial or pilot", "Correcting a mistake"],
  featureOff: ["Garage asked for it", "Garage doesn't use it", "Payment overdue", "Trial or pilot ended", "Correcting a mistake"],
  productLine: ["Garage asked for it", "Agreed with the owner", "Garage doesn't use it", "Correcting a mistake"],
  garageActive: ["Dues paid", "Issue resolved", "Garage asked to start again", "Correcting a mistake"],
  garageInactive: ["Garage asked for it", "Garage closed for now", "Not using CarVolf", "Duplicate or test garage"],
  garageSuspended: ["Payment overdue", "Misuse of the account", "Documents not verified", "Security concern"],
  cancelSubscription: ["Garage asked to cancel", "Payment overdue", "Garage closed", "Started by mistake"],
  archiveGarage: ["Garage closed", "Garage stopped using CarVolf", "Duplicate garage", "Test garage"],
  resetMfa: ["Lost phone", "Changed phone", "Lost backup codes", "Authenticator app not working"],
  rejectChange: ["Details don't match the documents", "Document missing or unreadable", "GSTIN belongs to another business", "Duplicate request"],
  rejectPayment: ["No transfer with this reference number has arrived", "The amount doesn't match", "This reference number was already used"],
  voidInvoice: ["Billed to the wrong customer", "Wrong items or prices", "Wrong GST details", "Duplicate invoice", "Customer cancelled"],
  forceClose: ["Fitted from the shelf, bill not entered yet", "Customer supplied the part", "Part no longer needed", "Customer needs the vehicle now"],
  declineAppointment: ["Fully booked that day", "Closed that day", "Service not offered", "Vehicle not serviced here"],
  cancelAppointment: ["Customer changed plans", "Customer went elsewhere", "Garage can't take the vehicle", "Booked by mistake"],
  declineRegistration: ["Not our customer", "Couldn't reach them", "Wrong garage", "Duplicate or fake"],
  leave: ["Personal work", "Family function", "Not well", "Medical appointment", "Travel"],
} as const satisfies Record<string, readonly string[]>;
