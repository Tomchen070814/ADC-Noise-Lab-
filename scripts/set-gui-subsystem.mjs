import { readFileSync, writeFileSync } from "node:fs";

const executablePath = process.argv[2];

if (!executablePath) {
  throw new Error("Expected a Windows executable path.");
}

const executable = readFileSync(executablePath);

if (executable.toString("ascii", 0, 2) !== "MZ") {
  throw new Error("The output is not a PE executable.");
}

const peOffset = executable.readUInt32LE(0x3c);

if (executable.toString("ascii", peOffset, peOffset + 4) !== "PE\u0000\u0000") {
  throw new Error("The PE header is missing.");
}

const optionalHeaderOffset = peOffset + 24;
const optionalHeaderMagic = executable.readUInt16LE(optionalHeaderOffset);

if (optionalHeaderMagic !== 0x10b && optionalHeaderMagic !== 0x20b) {
  throw new Error("Unsupported PE optional header.");
}

const subsystemOffset = optionalHeaderOffset + 68;
executable.writeUInt16LE(2, subsystemOffset);
writeFileSync(executablePath, executable);
