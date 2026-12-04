import { describe, expect, it } from "vitest";
import { extractMenuDocument } from "../server/domain/menuParser.server.js";

describe("menu document text extraction", () => {
  it("accepts UTF-8 text uploads as a direct import source", async () => {
    const result = await extractMenuDocument(
      new TextEncoder().encode("COFFEE\nLatte 120 EGP"),
      true,
    );

    expect(result).toMatchObject({
      text: "COFFEE\nLatte 120 EGP",
      pageCount: 1,
      textExtractor: "pre-extracted-text",
    });
  });

  it("uses supplied extracted text for PDFs and rejects raw PDF bytes", async () => {
    const pdfBytes = new TextEncoder().encode("%PDF-1.7");

    await expect(extractMenuDocument(pdfBytes, false)).rejects.toThrow(
      "PDF text extraction is unavailable",
    );
    await expect(
      extractMenuDocument(pdfBytes, false, "COFFEE\nLatte 120 EGP"),
    ).resolves.toMatchObject({
      text: "COFFEE\nLatte 120 EGP",
      pageCount: 1,
    });
  });
});
