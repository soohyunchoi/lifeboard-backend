// CloudFront viewer-request function (cloudfront-js-2.0) guarding device frames.
// The stack substitutes __DEVICE_KEY__ with a JSON string literal at synth time.
const DEVICE_KEY = __DEVICE_KEY__;

function handler(event) {
  const header = event.request.headers["x-lifeboard-key"];
  if (!header || header.value !== DEVICE_KEY) {
    return { statusCode: 403, statusDescription: "Forbidden" };
  }
  return event.request;
}
