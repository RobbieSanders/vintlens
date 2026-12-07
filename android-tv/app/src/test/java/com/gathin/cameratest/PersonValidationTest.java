package com.gathin.cameratest;
import java.util.*;
import org.junit.Test;
import static org.junit.Assert.*;
public class PersonValidationTest {
    private PersonValidation.Box box(float l,float t,float r,float b){return new PersonValidation.Box(l,t,r,b,43);}
    @Test public void rejectsRoomSizedFalsePositive(){
        assertNotNull(PersonValidation.reject(box(.16f,0,.98f,1),"Full frame"));
        assertNotNull(PersonValidation.reject(box(.1f,.4f,.8f,.65f),"Full frame"));
        assertNull(PersonValidation.reject(box(.4f,.3f,.57f,.85f),"Full frame"));
        assertNull(PersonValidation.reject(box(.4f,.4f,.65f,.75f),"Full frame"));
    }
    @Test public void exclusionIsOptional(){
        PersonValidation.Box b=box(.4f,.05f,.5f,.25f);
        assertNull(PersonValidation.reject(b,"Full frame"));
        assertNotNull(PersonValidation.reject(b,"Ignore top 20%"));
    }
    @Test public void requiresThreeSpatiallyConsistentFrames(){
        PersonValidation.Tracker t=new PersonValidation.Tracker();
        assertFalse(t.observe(Collections.singletonList(box(.4f,.3f,.55f,.8f)),1000));
        assertFalse(t.observe(Collections.singletonList(box(.43f,.3f,.58f,.8f)),2000));
        assertTrue(t.observe(Collections.singletonList(box(.46f,.3f,.61f,.8f)),3000));
        assertFalse(t.observe(Collections.emptyList(),4000));
        assertFalse(t.observe(Collections.singletonList(box(.1f,.3f,.25f,.8f)),5000));
        assertFalse(t.observe(Collections.singletonList(box(.7f,.3f,.85f,.8f)),6000));
        assertEquals(1,t.streak());
        assertFalse(t.observe(Collections.singletonList(box(.7f,.3f,.85f,.8f)),25000));
        assertEquals(1,t.streak());
    }
    @Test public void enhancementDoesNotModifyOriginalOrColorImage(){
        int[] gray={0xff202020,0xff242424,0xff303030,0xff606060};int[] copy=gray.clone();
        assertTrue(PersonValidation.enhance(gray,2,2,true).applied);assertArrayEquals(copy,gray);
        int[] color={0xffff0000,0xffff0000,0xffff0000,0xffff0000};
        assertFalse(PersonValidation.enhance(color,2,2,true).applied);
    }
    @Test public void balancedAllowsMissedFramesButNotExpiredOnes(){
        PersonValidation.Tracker t=new PersonValidation.Tracker();
        List<PersonValidation.Box> one=Collections.singletonList(box(.4f,.3f,.55f,.8f));
        assertFalse(t.observe(one,1000,"Balanced"));
        assertFalse(t.observe(Collections.emptyList(),2000,"Balanced"));
        assertTrue(t.observe(one,3000,"Balanced"));
        t.reset();assertTrue(t.observe(one,1000,"Responsive"));
        t.reset();assertFalse(t.observe(one,1000,"Balanced"));
        for(int j=2;j<=5;j++)assertFalse(t.observe(Collections.emptyList(),j*1000,"Balanced"));
        assertFalse(t.observe(one,6000,"Balanced"));
    }
    @Test public void letterboxAndZoomMapToOriginalFrame(){
        PersonValidation.Framing full=new PersonValidation.Framing(320,180,320,320,false);
        assertEquals(70f,full.padY,.01f);
        assertNull(full.map(.1f,0,.3f,.1f,50));
        PersonValidation.Box b=full.map(.4f,.3125f,.6f,.6875f,50);
        assertNotNull(b);assertEquals(.4f,b.left,.001f);assertEquals(1f/6f,b.top,.001f);
        PersonValidation.Framing zoom=new PersonValidation.Framing(320,180,320,320,true);
        b=zoom.map(.3f,.2f,.7f,.8f,50);assertNotNull(b);assertEquals(.3875f,b.left,.001f);
        assertNull(zoom.map(0,0,1,1,50));
    }
}
