export class ConversationProviderError extends Error {
  constructor(readonly kind: "rejected" | "ambiguous" | "terminal") {
    const message = {
      rejected: "The conversation provider rejected the request.",
      ambiguous: "The conversation provider outcome is unknown.",
      terminal:
        "The conversation provider ended the request without confirming usage.",
    };
    super(message[kind]);
    this.name = "ConversationProviderError";
  }
}
