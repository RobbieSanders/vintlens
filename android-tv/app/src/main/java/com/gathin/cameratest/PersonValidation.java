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
    static float iou(float l1,float t1,float r1,float b1,float l2,float t2,float r2,float b2){
        float ix=Math.max(0f,Math.min(r1,r2)-Math.max(l1,l2)),iy=Math.max(0f,Math.min(b1,b2)-Math.max(t1,t2));
        float inter=ix*iy;if(inter<=0f)return 0f;
        float a1=Math.max(0f,r1-l1)*Math.max(0f,b1-t1),a2=Math.max(0f,r2-l2)*Math.max(0f,b2-t2);
        float union=a1+a2-inter;return union>0f?inter/union:0f;
    }
    /** True when a higher-or-equal confidence non-target detection (e.g. tv, chair, couch) overlaps the box. */
    static boolean suppressedByOtherClass(float l,float t,float r,float b,float score,List<float[]> otherBoxes){
        if(otherBoxes==null||otherBoxes.isEmpty())return false;
        for(float[] o:otherBoxes){
            if(o==null||o.length<5)continue;
            if(o[4]>=score&&iou(l,t,r,b,o[0],o[1],o[2],o[3])>=0.50f)return true;
        }
        return false;
    }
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

    /** Per-camera adaptive background & motion-in-box filter for suppressing static false positives. */
    static final class SceneBackground {
        static final class Evaluation {
            final List<Box> active;
            final List<Integer> keptIndices;
            final int staticRejected;
            Evaluation(List<Box> active,List<Integer> keptIndices,int staticRejected){
                this.active=active;this.keptIndices=keptIndices;this.staticRejected=staticRejected;
            }
        }
        private float[] bg;
        private int[] prev;
        private int gw,gh;
        void reset(){bg=null;prev=null;gw=0;gh=0;}
        /** Fast motion-first pre-gate: returns false when scene is completely still so AI can sleep. */
        boolean checkActivity(int[] pixels,int width,int height){
            if(pixels==null||width<=0||height<=0||pixels.length<width*height)return true;
            int nextGw=Math.min(width,80),nextGh=Math.min(height,45);
            if(bg==null||prev==null||gw!=nextGw||gh!=nextGh)return true;
            int[] curr=downsample(pixels,width,height,nextGw,nextGh);
            int total=gw*gh;
            int bgShift=medianShift(curr,bg),prevShift=medianShift(curr,prev);
            int fg=0,mot=0;
            for(int i=0;i<total;i++){
                if(Math.abs(curr[i]-bg[i]-bgShift)>=18f)fg++;
                if(Math.abs(curr[i]-prev[i]-prevShift)>=16)mot++;
                if(fg>=6||mot>=6)return true;
            }
            for(int i=0;i<total;i++)bg[i]+=0.05f*(curr[i]-bg[i]);
            prev=curr;
            return false;
        }
        private static int[] downsample(int[] pixels,int width,int height,int gw,int gh){
            int[] out=new int[gw*gh];
            float sx=width/(float)gw,sy=height/(float)gh;
            for(int gy=0;gy<gh;gy++){
                int y0=(int)(gy*sy),y1=Math.max(y0+1,Math.min(height,(int)((gy+1)*sy)));
                for(int gx=0;gx<gw;gx++){
                    int x0=(int)(gx*sx),x1=Math.max(x0+1,Math.min(width,(int)((gx+1)*sx)));
                    int sum=0,count=0;
                    for(int y=y0;y<y1;y++){
                        int row=y*width;
                        for(int x=x0;x<x1;x++){sum+=lum(pixels[row+x]);count++;}
                    }
                    out[gy*gw+gx]=count>0?Math.round(sum/(float)count):0;
                }
            }
            return out;
        }
        private static int medianShift(int[] curr,float[] ref){
            int[] hist=new int[511];
            for(int i=0;i<curr.length;i++){
                int d=Math.max(-255,Math.min(255,Math.round(curr[i]-ref[i])));
                hist[d+255]++;
            }
            int acc=0,half=curr.length/2;
            for(int i=0;i<hist.length;i++){acc+=hist[i];if(acc>half)return i-255;}
            return 0;
        }
        private static int medianShift(int[] curr,int[] ref){
            int[] hist=new int[511];
            for(int i=0;i<curr.length;i++){
                int d=Math.max(-255,Math.min(255,curr[i]-ref[i]));
                hist[d+255]++;
            }
            int acc=0,half=curr.length/2;
            for(int i=0;i<hist.length;i++){acc+=hist[i];if(acc>half)return i-255;}
            return 0;
        }
        Evaluation evaluate(int[] pixels,int width,int height,List<Box> boxes,boolean keepPresent){
            if(pixels==null||width<=0||height<=0||pixels.length<width*height){
                ArrayList<Integer> idx=new ArrayList<>(boxes.size());
                for(int i=0;i<boxes.size();i++)idx.add(i);
                return new Evaluation(new ArrayList<>(boxes),idx,0);
            }
            int nextGw=Math.min(width,80),nextGh=Math.min(height,45);
            int[] curr=downsample(pixels,width,height,nextGw,nextGh);
            if(bg==null||prev==null||gw!=nextGw||gh!=nextGh){
                gw=nextGw;gh=nextGh;bg=new float[curr.length];
                for(int i=0;i<curr.length;i++)bg[i]=curr[i];
                prev=curr;
                return new Evaluation(Collections.emptyList(),Collections.emptyList(),boxes.size());
            }
            int total=gw*gh;
            int bgShift=medianShift(curr,bg),prevShift=medianShift(curr,prev);
            int rawGlobalFg=0,globalFg=0,globalMot=0;
            for(int i=0;i<total;i++){
                if(Math.abs(curr[i]-bg[i])>=18f)rawGlobalFg++;
                if(Math.abs(curr[i]-bg[i]-bgShift)>=18f)globalFg++;
                if(Math.abs(curr[i]-prev[i]-prevShift)>=16)globalMot++;
            }
            if(!keepPresent&&rawGlobalFg/(float)total>0.78f&&globalFg/(float)total>=0.40f&&globalMot/(float)total>=0.40f){
                for(int i=0;i<total;i++)bg[i]=curr[i];
                prev=curr;
                return new Evaluation(Collections.emptyList(),Collections.emptyList(),boxes.size());
            }
            ArrayList<Box> active=new ArrayList<>();
            ArrayList<Integer> kept=new ArrayList<>();
            ArrayList<int[]> regions=new ArrayList<>();
            int staticRejected=0;
            for(int idx=0;idx<boxes.size();idx++){
                Box b=boxes.get(idx);
                int x0=Math.max(0,Math.min(gw-1,(int)Math.floor(clip(b.left)*gw)));
                int y0=Math.max(0,Math.min(gh-1,(int)Math.floor(clip(b.top)*gh)));
                int x1=Math.max(x0+1,Math.min(gw,(int)Math.ceil(clip(b.right)*gw)));
                int y1=Math.max(y0+1,Math.min(gh,(int)Math.ceil(clip(b.bottom)*gh)));
                int fg=0,mot=0,cells=0;
                for(int y=y0;y<y1;y++){
                    int row=y*gw;
                    for(int x=x0;x<x1;x++){
                        int i=row+x;
                        if(Math.abs(curr[i]-bg[i]-bgShift)>=18f)fg++;
                        if(Math.abs(curr[i]-prev[i]-prevShift)>=16)mot++;
                        cells++;
                    }
                }
                float fgRatio=cells>0?fg/(float)cells:0f;
                float motRatio=cells>0?mot/(float)cells:0f;
                if(fgRatio>=0.08f||motRatio>=0.04f||(keepPresent&&fgRatio>=0.03f)){
                    active.add(b);kept.add(idx);
                    regions.add(new int[]{x0,y0,x1,y1,(keepPresent||motRatio>=0.02f)?1:0});
                }else{
                    staticRejected++;
                }
            }
            float[] alphaMap=new float[total];
            Arrays.fill(alphaMap,0.05f);
            for(int[] r:regions){
                float a=r[4]==1?0f:0.004f;
                for(int y=r[1];y<r[3];y++){
                    int row=y*gw;
                    for(int x=r[0];x<r[2];x++)if(a<alphaMap[row+x])alphaMap[row+x]=a;
                }
            }
            for(int i=0;i<total;i++)if(alphaMap[i]>0f)bg[i]+=alphaMap[i]*(curr[i]-bg[i]);
            prev=curr;
            return new Evaluation(active,kept,staticRejected);
        }
    }
}
