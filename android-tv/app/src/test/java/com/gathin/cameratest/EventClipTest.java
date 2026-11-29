package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
public class EventClipTest {
    @Test public void recognizesAuthorizationFormatsWithoutValues(){
        assertEquals("S3 signature v4 fields",EventClip.signatureShape("X-Amz-Credential=example&X-Amz-Signature=example"));
        assertEquals("S3 signature v2 fields",EventClip.signatureShape("AWSAccessKeyId=example&Signature=example"));
        assertEquals("Three-part token-shaped value",EventClip.signatureShape("abc.def.ghi"));
        assertEquals("URL without query",EventClip.signatureShape("https://example.com/image.jpg"));
    }
    @Test public void acceptsOnlyAllowedMediaOrigins(){
        assertNotNull(EventClip.thumbnailUrl("wasabi","https://s3.wasabisys.com/example/image.jpg"));
        assertNull(EventClip.thumbnailUrl("other","https://s3.wasabisys.com/example/image.jpg"));
        assertNull(EventClip.thumbnailUrl("wasabi","https://wasabisys.com.example.com/image.jpg"));
        assertNull(EventClip.trusted("https://s3.wasabisys.com/example/movie.mp4"));
        assertNull(EventClip.trusted("https://s3.wasabisys.com/example/image.jpg?X-Amz-Credential=test&X-Amz-Signature=test"));
        assertNotNull(EventClip.trusted("https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test"));
    }
}
