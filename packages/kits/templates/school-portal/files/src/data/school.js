// The school's starting data. Phones in international format. Seeded into the database on first start.
export const CLASSES = [
  { id: "jss1a", name: "JSS 1A" },
  { id: "jss2a", name: "JSS 2A" },
];

export const SUBJECTS = [
  { id: "maths", name: "Mathematics" },
  { id: "english", name: "English Language" },
  { id: "basic-science", name: "Basic Science" },
  { id: "civic", name: "Civic Education" },
];

/** Teachers by phone number and the classes they take. */
export const TEACHERS = [
  { phone: "+2348011111111", name: "Mrs Adeyemi", classes: ["jss1a"] },
  { phone: "+2348022222222", name: "Mr Okafor", classes: ["jss2a"] },
];

export const STUDENTS = [
  { id: "st-001", admissionNo: "BFA/2026/001", firstName: "Tolu", lastName: "Bakare", classId: "jss1a", guardians: ["+2348033333333"] },
  { id: "st-002", admissionNo: "BFA/2026/002", firstName: "Chidinma", lastName: "Okeke", classId: "jss1a", guardians: ["+2348044444444"] },
  { id: "st-003", admissionNo: "BFA/2026/003", firstName: "Musa", lastName: "Bello", classId: "jss1a", guardians: ["+2348055555555"] },
  { id: "st-004", admissionNo: "BFA/2025/014", firstName: "Ife", lastName: "Bakare", classId: "jss2a", guardians: ["+2348033333333"] },
  { id: "st-005", admissionNo: "BFA/2025/015", firstName: "Efe", lastName: "Omoregie", classId: "jss2a", guardians: ["+2348066666666"] },
];

/** Fees per class for the current term, in minor units (kobo). */
export const FEES = { jss1a: 18500000, jss2a: 19500000 };
