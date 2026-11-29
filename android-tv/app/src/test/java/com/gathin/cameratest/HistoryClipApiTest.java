package com.gathin.cameratest;
import org.junit.Test;
import static org.junit.Assert.*;
import com.google.protobuf.CodedInputStream;
import com.google.protobuf.CodedOutputStream;
import java.io.ByteArrayOutputStream;

public class HistoryClipApiTest {
    @Test public void requestEncodesHistoryId()throws Exception{
        CodedInputStream in=CodedInputStream.newInstance(HistoryClipApi.request("event-id"));
        assertEquals(10,in.readTag());assertEquals("event-id",in.readString());assertTrue(in.isAtEnd());
        assertFalse(HistoryClipApi.validId("../event"));
    }
    @Test public void responseReadsClipField()throws Exception{
        String url="https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test";
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        CodedOutputStream out=CodedOutputStream.newInstance(bytes);out.writeByteArray(1,new byte[0]);out.writeString(2,url);out.flush();
        assertEquals(url,HistoryClipApi.response(bytes.toByteArray()));
    }
    @Test(expected=java.io.IOException.class) public void refusesUnknownMediaHost()throws Exception{
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
        CodedOutputStream out=CodedOutputStream.newInstance(bytes);out.writeString(2,"https://example.com/movie.mp4");out.flush();
        HistoryClipApi.response(bytes.toByteArray());
    }
}
