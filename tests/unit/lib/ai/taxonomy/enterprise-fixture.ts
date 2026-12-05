/** A synthetic enterprise model (no tenant data): two libraries and a dictionary, shaped like an imported enterprise standard. */
const f = (name: string, type: string, dictionaryEntryName = name) => ({ name, type, dictionaryEntryName });

export const LIBRARIES = [
  {
    name: "B Library",
    entities: [
      { name: "Device", fields: [f("Device Key", "numeric"), f("Device Kind Code", "string"), f("Device Kind Name", "string"), f("Operating System Name", "string")] },
    ],
  },
  {
    name: "A Library",
    entities: [
      {
        name: "Customer Profile",
        fields: [
          f("Profile Key", "numeric"), f("Given Name", "string"), f("Family Name", "string"), f("Email Address", "string"),
          f("Email Address Encrypt", "string"), f("Email Address Hashed", "string"), f("Time Profile Created MS", "numeric"),
          f("Is Verified", "string"), f("Birth Date Value", "string"), f("Tax Number Encrypt", "string"),
        ],
      },
      { name: "Ledger Account", fields: [f("Balance Amount", "decimal"), f("Account Number", "numeric"), f("Opened Time", "utcDateTime"), f("Cutoff Time", "plainTime")] },
      { name: "Postal Location", fields: [f("City Name", "string"), f("Postal Area Code", "string"), f("Given Name", "string")] },
    ],
  },
];

export const DICTIONARY = [
  { name: "Email Address", type: "string", classification: "PII" },
  { name: "Given Name", type: "string", classification: "PII" },
  { name: "Balance Amount", type: "decimal", classification: "SENSITIVE" },
  { name: "Tax Number Encrypt", type: "string", classification: "NEVER_STORED" },
  { name: "Loyalty Tier", type: "string", classification: "INTERNAL" },
  { name: "Email Address Hashed", type: "string", classification: "SENSITIVE" },
];
