package com.gathin.cameratest;

import java.util.*;

final class PersonValidation {
    static final class Box {
        final float left,top,right,bottom;final int confidence;
        Box(float left,float top,float right,float bottom,int confidence){this.left=left;this.top=top;this.right=right;this.bottom=bottom;this.confidence=confidence;}
        float width(){return right-left;}float height(){return bottom-top;}
        float cx(){return (left+right)/2;}float cy(){return (top+bottom)/2;}
    }
    private static float clip(float x){return Math.max(0f,Math.min(1f,x));}
    static String reject(Box b,String zone){return reject(b,zone,"person");}
    static String reject(Box b,String zone,String label){
        if(!Float.isFinite(b.left)||!Float.isFinite(b.top)||!Float.isFinite(b.right)||!Float.isFinite(b.bottom))return "Invalid coordinates";
        if(b.left<-.25f||b.top<-.25f||b.right>1.25f||b.bottom>1.25f)return "Box far outside frame";
        float w=clip(b.right)-clip(b.left),h=clip(b.bottom)-clip(b.top);
        if(w<=0||h<=0)return "Invalid box";
        boolean highConf=b.confidence>=65;
        float maxArea=highConf?.85f:.65f,maxW=highConf?.92f:.85f;
        if(w*h>maxArea||w>maxW)return "Rejected oversized box";
        if(w<.015f||h<.03f)return "Rejected tiny box";
        float maxAspect="vehicle".equals(label)||"animal".equals(label)?3.6f:highConf?2.4f:1.8f;
        if(w*320f/(h*180f)>maxAspect)return "Rejected wide box";
        if(!DetectionZones.allows(b.left,b.top,b.right,b.bottom,zone))return "Outside detection area";
        return null;
    }
    static boolean related(Box a,Box b){
        float w=Math.max(0,Math.min(a.right,b.right)-Math.max(a.left,b.left)),h=Math.max(0,Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
        float intersection=w*h,union=a.width()*a.height()+b.width()*b.height()-intersection;
        if(union>0&&intersection/union>=.15f)return true;
        float dx=Math.abs(a.cx()-b.cx()),dy=Math.abs(a.cy()-b.cy());
        float areaA=a.width()*a.height(),areaB=b.width()*b.height();
        return dx<=Math.max(.08f,Math.max(a.width(),b.width())*.65f)&&dy<=Math.max(.08f,Math.max(a.height(),b.height())*.5f)&&areaA>0&&areaB>0&&Math.min(areaA,areaB)/Math.max(areaA,areaB)>=.2f;
    }
    static final class Tracker{
        private static final long MAX_GAP_MS=12000L;
        private static final class Track{final Box box;final int mask;Track(Box box,int mask){this.box=box;this.mask=mask;}}
        private List<Track> tracks=new ArrayList<>();private long last=-1;private int best;
        static int required(String mode){return "Responsive".equals(mode)?1:"Strict".equals(mode)?3:2;}
        boolean observe(List<Box> boxes,long now){return observe(boxes,now,"Strict");}
        boolean observe(List<Box> boxes,long now,String mode){
            if(last<0||now<last||now-last>MAX_GAP_MS)reset();
            last=now;List<Track> next=new ArrayList<>();best=0;
            boolean strict="Strict".equals(mode);
            for(Box b:boxes){
                int mask=1;
                for(Track t:tracks)if(related(t.box,b)){
                    int candidate=((t.mask<<1)&31)|1;
                    if(Integer.bitCount(candidate)>Integer.bitCount(mask))mask=candidate;
                }
                next.add(new Track(b,mask));best=Math.max(best,Math.min(required(mode),Integer.bitCount(mask)));
            }
            if(!strict)for(Track t:tracks){int shifted=(t.mask<<1)&31;if(shifted!=0){boolean matched=false;for(Box b:boxes)if(related(t.box,b)){matched=true;break;}if(!matched)next.add(new Track(t.box,shifted));}}
            tracks=next;return best>=required(mode);
        }
        int streak(){return best;}
        void reset(){tracks=new ArrayList<>();last=-1;best=0;}
    }
    static final class Framing{
        final int width,height,outW,outH;final float cropX,cropW,scale,padX,padY,contentW,contentH;
        Framing(int width,int height,int outW,int outH,boolean zoom){
            this.width=width;this.height=height;this.outW=outW;this.outH=outH;
            cropW=zoom?Math.min(width,height):width;cropX=(width-cropW)/2;
            scale=Math.min(outW/cropW,outH/(float)height);contentW=cropW*scale;contentH=height*scale;
            padX=(outW-contentW)/2;padY=(outH-contentH)/2;
        }
        boolean content(int x,int y){return x>=padX&&x<padX+contentW&&y>=padY&&y<padY+contentH;}
        float sourceX(int x){return Math.max(cropX,Math.min(cropX+cropW-1,cropX+(x-padX)/scale));}
        float sourceY(int y){return Math.max(0,Math.min(height-1,(y-padY)/scale));}
        Box map(float l,float t,float r,float b,int confidence){
            if(!Float.isFinite(l)||!Float.isFinite(t)||!Float.isFinite(r)||!Float.isFinite(b)||r<=l||b<=t)return null;
            float x1=l*outW,x2=r*outW,y1=t*outH,y2=b*outH;
            float raw=(x2-x1)*(y2-y1);
            float ix1=Math.max(x1,padX),ix2=Math.min(x2,padX+contentW),iy1=Math.max(y1,padY),iy2=Math.min(y2,padY+contentH);
            if(ix2<=ix1||iy2<=iy1||((ix2-ix1)*(iy2-iy1))/raw<.60f)return null;
            if((ix2-ix1)*(iy2-iy1)/(contentW*contentH)>.65f)return null;
            return new Box((cropX+(ix1-padX)/scale)/width,(iy1-padY)/scale/height,(cropX+(ix2-padX)/scale)/width,(iy2-padY)/scale/height,confidence);
        }
    }
    static final class Enhancement{final int[] pixels;final boolean applied;Enhancement(int[] pixels,boolean applied){this.pixels=pixels;this.applied=applied;}}
    private static int lum(int p){return (77*((p>>16)&255)+150*((p>>8)&255)+29*(p&255))>>8;}
    static Enhancement enhance(int[] pixels,int width,int height,boolean enabled){
        if(!enabled)return new Enhancement(pixels,false);
        int neutral=0,n=0;int[] histogram=new int[256];
        for(int i=0;i<pixels.length;i+=4){
            int p=pixels[i],r=(p>>16)&255,g=(p>>8)&255,b=p&255;
            if(Math.max(r,Math.max(g,b))-Math.min(r,Math.min(g,b))<=12)neutral++;
            histogram[lum(p)]++;n++;
        }
        if(n==0||neutral*100<n*95)return new Enhancement(pixels,false);
        int low=0,high=255,sum=0;
        while(low<255&&(sum+=histogram[low])<Math.max(1,n/20))low++;
        sum=0;while(high>0&&(sum+=histogram[high])<Math.max(1,n/20))high--;
        int span=Math.max(1,high-low);
        int[] lut=new int[256];
        for(int i=0;i<256;i++){
            double norm=Math.max(0.0,Math.min(1.0,(i-low)/(double)span));
            lut[i]=Math.max(0,Math.min(255,(int)Math.round(Math.pow(norm,0.72)*255.0)));
        }
        int[] gray=new int[pixels.length],out=new int[pixels.length];
        for(int i=0;i<gray.length;i++)gray[i]=lum(pixels[i]);
        for(int y=0;y<height;y++)for(int x=0;x<width;x++){
            int i=y*width+x,v=gray[i],total=v*4,weight=4;
            if(x>0&&Math.abs(gray[i-1]-v)<=18){total+=gray[i-1];weight++;}
            if(x+1<width&&Math.abs(gray[i+1]-v)<=18){total+=gray[i+1];weight++;}
            if(y>0&&Math.abs(gray[i-width]-v)<=18){total+=gray[i-width];weight++;}
            if(y+1<height&&Math.abs(gray[i+width]-v)<=18){total+=gray[i+width];weight++;}
            int value=lut[Math.max(0,Math.min(255,Math.round(total/(float)weight)))];
            out[i]=0xff000000|(value<<16)|(value<<8)|value;
        }
        return new Enhancement(out,true);
    }
}
