package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class RecordingLoaderTest{
 @Test public void retriesTransientOnly(){
  assertTrue(RecordingLoader.retryable(new java.net.SocketTimeoutException()));
  assertTrue(RecordingLoader.retryable(new java.io.IOException("Clip gRPC: UNAVAILABLE")));
  assertTrue(RecordingLoader.retryable(new java.io.IOException("Clip HTTP 503 (no redirect or credential forwarding)")));
  assertFalse(RecordingLoader.retryable(new java.io.IOException("Clip HTTP 403 (no redirect or credential forwarding)")));
  assertFalse(RecordingLoader.retryable(new java.io.IOException("Clip gRPC: PERMISSION_DENIED")));
  assertFalse(RecordingLoader.retryable(new java.io.IOException("Camera authorization or privacy check failed")));
  assertFalse(RecordingLoader.retryable(new java.io.IOException("Clip HTTP 429 (no redirect or credential forwarding)")));
 }
}
