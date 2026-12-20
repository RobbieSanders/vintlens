package com.gathin.cameratest;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.net.Uri;
import android.os.*;
import android.provider.Settings;
import android.text.InputType;
import android.view.*;
import android.view.inputmethod.EditorInfo;
import android.widget.*;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;
import java.util.*;
import java.util.concurrent.*;

/** Camera dashboard, list, organize and LibVLC live tiles. */
abstract class CameraScreens extends AuthScreens {
    String cameraKey(VivintClient.Camera c){return c.key;}
    SharedPreferences cameraPrefs(){return getSharedPreferences("camera_layout",MODE_PRIVATE);}
    boolean hidden(VivintClient.Camera c){return cameraPrefs().getBoolean("hidden:"+cameraKey(c),false);}
    boolean favorite(VivintClient.Camera c){return cameraPrefs().getBoolean("favorite:"+cameraKey(c),false);}
    void setCameras(List<VivintClient.Camera> found){
        allCameras.clear();allCameras.addAll(found);applyLayout();
        String last=cameraPrefs().getString("lastCamera","");
        for(int i=0;i<cameras.size();i++)if(last.equals(cameras.get(i).key)){selectedIndex=i;gridPage=i/capacity();break;}
    }
    void applyLayout(){
        allCameras.sort(Comparator.comparingInt((VivintClient.Camera c)->favorite(c)?0:1)
            .thenComparingInt(c->cameraPrefs().getInt("order:"+cameraKey(c),Integer.MAX_VALUE)));
        cameras=new ArrayList<>();
        for(VivintClient.Camera c:allCameras)if(!hidden(c))cameras.add(c);
    }
    int capacity(){
        return alerts.get("lowMemory",false)||cameraPrefs().getInt("layout",4)==1?1:4;
    }
    void showManage(){
        if(settingsUntil<=SystemClock.elapsedRealtime()){settingsCategory="Cameras";verifySettings();return;}
        if(!unlocked("manage","Camera organization","Favorite cameras appear first. Hidden cameras remain available in All cameras.",true))return;
        ui.removeCallbacks(settingsExpiry);ui.postDelayed(settingsExpiry,Math.max(1,settingsUntil-SystemClock.elapsedRealtime()));
        section("Dashboard layout");
        LinearLayout layouts=toolbar();
        tool(layouts,capacity()==1?"● Focus":"Focus",()->{cameraPrefs().edit().putInt("layout",1).apply();gridPage=0;showManage();});
        tool(layouts,capacity()==4?"● Quad":"Quad",()->{cameraPrefs().edit().putInt("layout",4).apply();gridPage=0;showManage();});
        section("Your cameras");
        for(int i=0;i<allCameras.size();i++){
            final int index=i;VivintClient.Camera camera=allCameras.get(i);
            root.addView(text(camera.name,17,WHITE));
            LinearLayout bar=toolbar();
            tool(bar,favorite(camera)?"★ Favorite":"☆ Favorite",()->{cameraPrefs().edit().putBoolean("favorite:"+cameraKey(camera),!favorite(camera)).apply();applyLayout();showManage();});
            tool(bar,hidden(camera)?"Show":"Hide",()->{cameraPrefs().edit().putBoolean("hidden:"+cameraKey(camera),!hidden(camera)).apply();applyLayout();showManage();});
            Button up=tool(bar,"↑ Move",()->moveCamera(index,-1));up.setEnabled(i>0);
            Button down=tool(bar,"↓ Move",()->moveCamera(index,1));down.setEnabled(i+1<allCameras.size());
        }
        button("Done",this::showGrid);
    }
    void moveCamera(int index,int delta){
        int other=index+delta;if(other<0||other>=allCameras.size())return;
        if(favorite(allCameras.get(index))!=favorite(allCameras.get(other))){status.setText("Reorder within the same favorite group.");return;}
        Collections.swap(allCameras,index,other);
        SharedPreferences.Editor edit=cameraPrefs().edit();
        for(int i=0;i<allCameras.size();i++)edit.putInt("order:"+cameraKey(allCameras.get(i)),i);
        edit.apply();applyLayout();showManage();
    }
    void openRequested(){
        String requested=targetCamera;targetCamera=null;
        if(requested!=null)for(VivintClient.Camera c:allCameras)if(requested.equals(c.name)){singleReturn=notificationEntry?"exit":"grid";showSingle(c,preferredHd(c));return;}
        if(notificationOnly){notificationOnly=false;sessionUntil=0;viewUntil=0;showPin("Camera not found. Unlock to view all cameras.");return;}
        notificationEntry=false;showGrid();
    }
    boolean unlocked(String name,String title,String description,boolean scroll){
        if(sessionUntil<=System.currentTimeMillis()||viewUntil<=System.currentTimeMillis()||!vault.exists()){expireView();return false;}
        if(notificationOnly&&!"single".equals(name)){finish();return false;}
        releaseAll();screen=name;busy=false;page(title,description,scroll);
        if(patrolTick!=null){ui.removeCallbacks(patrolTick);patrolTick=null;}
        if(!"activity".equals(name))ui.removeCallbacks(activityRefresh);
        if(!"settings".equals(name)&&!"manage".equals(name)&&!"changePin".equals(name))ui.removeCallbacks(settingsExpiry);
        if(securityPrefs().getBoolean("keepAwake",true)&&("grid".equals(name)||"single".equals(name)||"recorded".equals(name)))getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        resetIdle();
        return true;
    }
    int pages(){return Math.max(1,(cameras.size()+capacity()-1)/capacity());}
    void showQuickControls(){
        if(!"grid".equals(screen)||notificationOnly)return;
        boolean snoozed=alerts.snoozedNow();
        boolean dnd=alerts.get("dnd",false);
        int patrolSec=cameraPrefs().getInt("patrolSeconds",0);
        ArrayList<String> items=new ArrayList<>();
        if(snoozed)items.add("Resume alerts now");
        else{items.add("Snooze alerts · 30 min");items.add("Snooze alerts · 1 hour");items.add("Snooze alerts · 2 hours");}
        items.add(dnd?"Turn Do Not Disturb OFF":"Turn Do Not Disturb ON");
        items.add(capacity()==1?"Switch layout to Quad (4)":"Switch layout to Focus (1)");
        items.add(patrolSec>0?"Turn Camera Patrol OFF (currently "+patrolSec+"s)":"Turn Camera Patrol ON (15s)");
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle("Quick controls")
            .setItems(items.toArray(new String[0]),(d,which)->{
                String choice=items.get(which);
                if(choice.startsWith("Resume")){alerts.setSnoozeUntil(0L);status.setText("Alerts resumed.");showGrid();}
                else if(choice.contains("30 min")){alerts.setSnoozeUntil(System.currentTimeMillis()+30L*60000L);showGrid();}
                else if(choice.contains("1 hour")){alerts.setSnoozeUntil(System.currentTimeMillis()+60L*60000L);showGrid();}
                else if(choice.contains("2 hours")){alerts.setSnoozeUntil(System.currentTimeMillis()+120L*60000L);showGrid();}
                else if(choice.contains("Do Not Disturb")){alerts.put("dnd",!dnd);status.setText(!dnd?"Do Not Disturb turned on.":"Do Not Disturb turned off.");}
                else if(choice.contains("Quad")){cameraPrefs().edit().putInt("layout",4).apply();gridPage=0;showGrid();}
                else if(choice.contains("Focus")){cameraPrefs().edit().putInt("layout",1).apply();gridPage=0;showGrid();}
                else if(choice.contains("Patrol OFF")){cameraPrefs().edit().putInt("patrolSeconds",0).apply();showGrid();}
                else if(choice.contains("Patrol ON")){cameraPrefs().edit().putInt("patrolSeconds",15).apply();showGrid();}
            }).setNegativeButton("Close",null).show();
    }
    void changePage(int delta){
        int next=gridPage+delta;if(next<0||next>=pages())return;
        gridPage=next;selectedIndex=gridPage*capacity();showGrid();
    }
    void showGrid(){
        gridPage=Math.max(0,Math.min(gridPage,pages()-1));
        if(!unlocked("grid","VintLens",cameras.size()+" cameras"+(overview==null?"":"  ·  "+overview.arm+" (last checked)")+(pages()>1?"  ·  Page "+(gridPage+1)+" of "+pages():""),false))return;
        gridOpenedAt=SystemClock.elapsedRealtime();gridTimings.clear();
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("gridTiming","Connecting dashboard cameras").apply();
        LinearLayout bar=toolbar();
        Button list=tool(bar,"All cameras",this::showList);
        tool(bar,"Activity",this::showActivity);
        tool(bar,"⚡ Quick",this::showQuickControls);
        tool(bar,"Settings",this::showSettings);
        tool(bar,"Lock",()->lock("Camera access locked."));
        if(pages()>1){
            Button previous=tool(bar,"‹ Previous",()->changePage(-1));previous.setEnabled(gridPage>0);previous.setFocusable(gridPage>0);
            Button next=tool(bar,"Next ›",()->changePage(1));next.setEnabled(gridPage+1<pages());next.setFocusable(gridPage+1<pages());
        }
        int patrolSec=cameraPrefs().getInt("patrolSeconds",0);
        if(patrolSec>0&&pages()>1){
            patrolTick=()->{
                if(!"grid".equals(screen)||protectedDialog!=null&&protectedDialog.isShowing())return;
                gridPage=(gridPage+1)%pages();selectedIndex=gridPage*capacity();showGrid();
            };
            ui.postDelayed(patrolTick,patrolSec*1000L);
        }
        int renewDays=SecurityPolicy.renewDaysLeft(sessionUntil,System.currentTimeMillis());
        if(renewDays>0&&!notificationOnly){
            Button renew=makeButton("Sign in again within "+renewDays+" day"+(renewDays==1?"":"s")+" to keep notifications  ·  Renew now ›",this::showRenew);
            renew.setTextColor(0xff102031);renew.setBackground(primaryBackground());
            LinearLayout.LayoutParams rp=new LinearLayout.LayoutParams(-1,dp(38));rp.topMargin=dp(6);root.addView(renew,rp);
        }
        long snoozeUntil=alerts.snoozeUntil();
        if(snoozeUntil>System.currentTimeMillis()&&!notificationOnly){
            Button snooze=makeButton("Alerts snoozed until "+android.text.format.DateFormat.format("h:mm a",snoozeUntil)+"  ·  Resume alerts ›",()->{alerts.setSnoozeUntil(0L);showGrid();});
            StateListDrawable snBg=new StateListDrawable();
            GradientDrawable snFocus=shape(0xff26435e,0xffffffff);snFocus.setStroke(dp(2),0xffffffff);
            snBg.addState(new int[]{android.R.attr.state_focused},snFocus);
            snBg.addState(new int[]{},shape(0xff192d42,ACCENT));
            snooze.setBackground(snBg);
            LinearLayout.LayoutParams sp=new LinearLayout.LayoutParams(-1,dp(38));sp.topMargin=dp(6);root.addView(snooze,sp);
        }
        updateBanner=makeButton(availableUpdate!=null?"VintLens for TV "+availableUpdate+" is available  ·  How to update ›":"",this::showUpdateDialog);
        StateListDrawable ubBg=new StateListDrawable();
        GradientDrawable ubFocus=shape(0xff26435e,0xffffffff);ubFocus.setStroke(dp(2),0xffffffff);
        ubBg.addState(new int[]{android.R.attr.state_focused},ubFocus);
        ubBg.addState(new int[]{},shape(0xff192d42,ACCENT));
        updateBanner.setBackground(ubBg);
        updateBanner.setVisibility(availableUpdate!=null&&!updateDismissed&&!notificationOnly?View.VISIBLE:View.GONE);
        LinearLayout.LayoutParams up=new LinearLayout.LayoutParams(-1,dp(38));up.topMargin=dp(6);root.addView(updateBanner,up);
        LinearLayout grid=new LinearLayout(this);grid.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams gp=new LinearLayout.LayoutParams(-1,0,1);gp.topMargin=dp(9);root.addView(grid,gp);
        tileButtons.clear();
        final int id=videoGeneration;
        int visibleCount=Math.max(0,Math.min(capacity(),cameras.size()-gridPage*capacity()));
        int columns=visibleCount<=1?1:2;
        int rows=visibleCount<=2?1:2;
        if(visibleCount==0){
            TextView empty=text("No cameras are shown on the dashboard. Use All cameras or Organize cameras in Settings.",15,MUTED);
            empty.setGravity(Gravity.CENTER);
            grid.addView(empty,new LinearLayout.LayoutParams(-1,-1));
        }else for(int row=0;row<rows;row++){
            LinearLayout line=new LinearLayout(this);line.setOrientation(LinearLayout.HORIZONTAL);
            grid.addView(line,new LinearLayout.LayoutParams(-1,0,1));
            for(int col=0;col<columns;col++){
                int local=row*columns+col,index=gridPage*capacity()+local;
                LinearLayout.LayoutParams tp=new LinearLayout.LayoutParams(0,-1,1);tp.setMargins(dp(4),dp(4),dp(4),dp(4));
                if(index>=cameras.size()){
                    View spacer=new View(this);line.addView(spacer,tp);continue;
                }
                LinearLayout tile=new LinearLayout(this);tile.setOrientation(LinearLayout.VERTICAL);tile.setPadding(dp(6),dp(5),dp(6),dp(6));
                tile.setBackground(glass());
                line.addView(tile,tp);
                VivintClient.Camera camera=cameras.get(index);
                FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(Color.BLACK);
                tile.addView(frame,new LinearLayout.LayoutParams(-1,0,1));
                VLCVideoLayout layout=new VLCVideoLayout(this);layout.setFocusable(false);layout.setFocusableInTouchMode(false);layout.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                frame.addView(layout,new FrameLayout.LayoutParams(-1,-1));
                TextView name=text((favorite(camera)?"★  ":"")+camera.name,15,WHITE);
                name.setPadding(dp(9),0,dp(8),0);name.setGravity(Gravity.CENTER_VERTICAL);name.setSingleLine(true);
                tile.addView(name,new LinearLayout.LayoutParams(-1,dp(28)));
                TextView caption=text("Connecting…",13,WHITE);caption.setGravity(Gravity.CENTER);caption.setBackgroundColor(0x990c1620);caption.setVisibility(View.VISIBLE);caption.setFocusable(false);frame.addView(caption,new FrameLayout.LayoutParams(-1,dp(30),Gravity.CENTER));
                tile.setId(View.generateViewId());tile.setFocusable(true);tile.setClickable(true);
                tile.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                tile.setContentDescription(camera.name+" camera");tile.setOnClickListener(view->openFromGrid(index));
                tile.setOnLongClickListener(view->{cameraOptions(camera,index);return true;});
                tileButtons.add(tile);frame.setFocusable(false);
                tile.setOnFocusChangeListener((view,focused)->{
                    GradientDrawable border=shape(focused?0xff263e50:0xff101823,focused?ACCENT:0xff29394a);
                    border.setStroke(dp(focused?3:1),focused?ACCENT:0xff29394a);tile.setBackground(border);
                    if(focused){selectedIndex=index;cameraPrefs().edit().putString("lastCamera",camera.key).apply();}
                });
                playback.postDelayed(()->{
                    if(videoGeneration==id&&"grid".equals(screen))start(camera,false,layout,caption);
                },local*300L);
            }
        }
        for(int i=0;i<tileButtons.size();i++){
            View b=tileButtons.get(i);
            if(columns==2&&i%2==0&&i+1<tileButtons.size())b.setNextFocusRightId(tileButtons.get(i+1).getId());
            if(i%2==1)b.setNextFocusLeftId(tileButtons.get(i-1).getId());
            if(i+2<tileButtons.size())b.setNextFocusDownId(tileButtons.get(i+2).getId());
            if(i>=2)b.setNextFocusUpId(tileButtons.get(i-2).getId());
            else{if(list.getId()==View.NO_ID)list.setId(View.generateViewId());b.setNextFocusUpId(list.getId());}
        }
        if(!tileButtons.isEmpty()){
            int focus=Math.max(0,Math.min(selectedIndex-gridPage*capacity(),tileButtons.size()-1));tileButtons.get(focus).requestFocus();
        }else list.requestFocus();
        loadOverview(false);
        if(!notificationOnly)checkForUpdates(false);
    }
    void cameraOptions(VivintClient.Camera camera,int index){
        final boolean hd=hdAvailable(camera);
        String[] items=hd?new String[]{"Open HD","Open SD","Refresh camera dashboard"}:new String[]{"Open SD","Refresh camera dashboard"};
        protectedDialog=new android.app.AlertDialog.Builder(this).setTitle(camera.name)
            .setItems(items,(dialog,which)->{
                int choice=hd?which:which+1;
                if(choice==2){refreshCameras();return;}
                selectedIndex=index;singleReturn="grid";rememberQuality(camera,choice==0);showSingle(camera,choice==0);
            }).setNegativeButton("Cancel",null).show();
    }
    void openFromGrid(int index){
        if(!"grid".equals(screen)||index<0||index>=cameras.size()||SystemClock.uptimeMillis()<ignoreConfirmUntil)return;
        selectedIndex=index;singleReturn="grid";VivintClient.Camera camera=cameras.get(index);showSingle(camera,preferredHd(camera));
    }
    void showList(){
        if(!unlocked("list","All cameras",allCameras.size()+" cameras · Select a camera to view live",false))return;
        LinearLayout bar=toolbar();
        Button back=tool(bar,"‹ Dashboard",this::showGrid);
        tool(bar,"Refresh",this::refreshCameras);tool(bar,"Settings",this::showSettings);tool(bar,"Lock",()->lock("Camera access locked."));
        ScrollView scroll=new ScrollView(this);scroll.setFillViewport(false);
        LinearLayout.LayoutParams sp=new LinearLayout.LayoutParams(-1,0,1);sp.topMargin=dp(10);root.addView(scroll,sp);
        LinearLayout catalog=new LinearLayout(this);catalog.setOrientation(LinearLayout.VERTICAL);scroll.addView(catalog,new ScrollView.LayoutParams(-1,-2));
        ArrayList<View> cards=new ArrayList<>();
        for(int i=0;i<allCameras.size();i+=2){
            LinearLayout row=new LinearLayout(this);catalog.addView(row,new LinearLayout.LayoutParams(-1,dp(104)));
            for(int j=i;j<Math.min(i+2,allCameras.size());j++){
                VivintClient.Camera c=allCameras.get(j);
                LinearLayout tile=new LinearLayout(this);tile.setOrientation(LinearLayout.HORIZONTAL);tile.setGravity(Gravity.CENTER_VERTICAL);
                tile.setPadding(dp(16),dp(10),dp(16),dp(10));tile.setBackground(focusBackground());
                tile.setFocusable(true);tile.setClickable(true);tile.setId(View.generateViewId());tile.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
                LinearLayout.LayoutParams cp=new LinearLayout.LayoutParams(0,-1,1);cp.setMargins(dp(4),dp(4),dp(4),dp(4));row.addView(tile,cp);
                ImageView icon=new ImageView(this);icon.setImageResource(R.drawable.ic_security);icon.setPadding(dp(8),dp(8),dp(8),dp(8));icon.setBackground(glass());
                LinearLayout.LayoutParams ip=new LinearLayout.LayoutParams(dp(48),dp(48));ip.rightMargin=dp(14);tile.addView(icon,ip);
                LinearLayout info=new LinearLayout(this);info.setOrientation(LinearLayout.VERTICAL);tile.addView(info,new LinearLayout.LayoutParams(0,-2,1));
                TextView name=text((favorite(c)?"★  ":"")+c.name,19,WHITE);name.setSingleLine(true);name.setEllipsize(android.text.TextUtils.TruncateAt.END);info.addView(name);
                info.addView(text(hidden(c)?"Hidden from dashboard · View live":"View live",12,MUTED));
                tile.addView(text("›",25,ACCENT));tile.setContentDescription(c.name+" camera. View live.");
                tile.setOnClickListener(view->{
                    int index=cameras.indexOf(c);if(index>=0){selectedIndex=index;gridPage=index/capacity();}
                    cameraPrefs().edit().putString("lastCamera",c.key).apply();singleReturn="list";showSingle(c,preferredHd(c));
                });
                cards.add(tile);
            }
            if(i+1>=allCameras.size())row.addView(new View(this),new LinearLayout.LayoutParams(0,-1,1));
        }
        back.setId(View.generateViewId());
        for(int i=0;i<cards.size();i++){
            View tile=cards.get(i);
            if(i%2==0&&i+1<cards.size())tile.setNextFocusRightId(cards.get(i+1).getId());
            if(i%2==1)tile.setNextFocusLeftId(cards.get(i-1).getId());
            if(i+2<cards.size())tile.setNextFocusDownId(cards.get(i+2).getId());
            tile.setNextFocusUpId(i>=2?cards.get(i-2).getId():back.getId());
        }
        if(!cards.isEmpty())cards.get(0).requestFocus();else back.requestFocus();
    }
    void refreshCameras(){
        if(busy||!unlocked("refresh","Refreshing cameras","Checking your Vivint account for new cameras…",true))return;
        busy=true;int g=generation;
        button("Cancel",()->{generation++;busy=false;showGrid();});
        worker.execute(()->{
            try{
                List<VivintClient.Camera> found=vault.cameraInventory(true);
                ui.post(()->{
                    if(!current(g)||!"refresh".equals(screen))return;
                    setCameras(found);gridPage=0;selectedIndex=0;busy=false;showGrid();
                });
            }catch(Exception e){
                String error=safe(e);
                ui.post(()->{
                    if(!current(g)||!"refresh".equals(screen))return;
                    busy=false;
                    if(!vault.exists()){lock(error);return;}
                    status.setText(error);
                    button("Try again",this::refreshCameras);
                });
            }
        });
    }
    VivintClient.Stream selectStream(VivintClient.Camera camera,boolean hd){
        String wanted=hd?"HD":"SD";
        for(VivintClient.Stream s:camera.streams)if(s.label.startsWith(wanted)&&!s.label.contains("without Opus"))return s;
        for(VivintClient.Stream s:camera.streams)if(s.label.startsWith(wanted))return s;
        return camera.streams.isEmpty()?null:camera.streams.get(0);
    }
    void reportGridTiming(VivintClient.Camera camera,String message){
        if(!"grid".equals(screen))return;
        gridTimings.put(camera.name,message);
        StringBuilder report=new StringBuilder();for(Map.Entry<String,String> entry:gridTimings.entrySet())report.append(entry.getKey()).append(": ").append(entry.getValue()).append("\n");
        getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("gridTiming",report.toString()).apply();
    }
    void start(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label){
        start(camera,hd,layout,label,0,false);
    }
    /** Camera-page history kept across pages for diagnostics and safe reports (last 16 lines). */
    void liveHistory(String line){
        SharedPreferences d=getSharedPreferences("alert_diagnostics",MODE_PRIVATE);
        ArrayList<String> lines=new ArrayList<>(Arrays.asList(d.getString("liveHistory","").split("\n")));
        lines.removeIf(String::isEmpty);
        lines.add(android.text.format.DateFormat.format("HH:mm:ss",System.currentTimeMillis())+" "+line);
        while(lines.size()>16)lines.remove(0);
        d.edit().putString("liveHistory",String.join("\n",lines)).apply();
    }
    void reconnect(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label,int attempt,boolean audio,int id,Slot slot){
        if(id!=videoGeneration||("single".equals(screen)&&shiftReplay))return;
        final int epoch=liveEpoch;
        if(slot!=null){
            if(slot.closed)return;
            slot.close();players.remove(slot);
        }
        boolean single="single".equals(screen);
        if(single)liveHistory(camera.name+" · "+(hd?"HD":"SD")+" · attempt "+(attempt+1)+" ended after "+(SystemClock.elapsedRealtime()-liveAttemptAt)+" ms: "
            +(slot==null?"player could not start":slot.frames?"video stopped":slot.output?"video output but no frames":"no video output"));
        boolean alternate=camera.streams.stream().anyMatch(s->s.label.startsWith(hd?"SD":"HD"));
        if(attempt>=(single?3:2)){
            if(single){getSharedPreferences("alert_diagnostics",MODE_PRIVATE).edit().putString("liveTiming","Live video unavailable after "+(attempt+1)+" attempts ("+(hd?"HD":"SD")+")").apply();liveHistory(camera.name+" · "+(hd?"HD":"SD")+" unavailable after "+(attempt+1)+" attempts");}
            if(!single)reportGridTiming(camera,"Unavailable after "+(attempt+1)+" attempts");
            // HD that fails every attempt does not work on this camera: stop offering it, show SD.
            if(single&&hd&&alternate){
                markHdUnavailable(camera);liveHistory(camera.name+" · HD hidden for this camera (did not play)");
                showSingle(camera,false,audio,false);
                showNotice("HD isn't available on this camera. Showing SD.");return;
            }
            label.setText(single?"Video unavailable · Try again later":"Unavailable · Open camera to retry");label.setVisibility(View.VISIBLE);return;
        }
        // The chosen quality never changes on its own (SD unless the viewer picked HD).
        boolean nextHd=hd;
        label.setText(single?"Reconnecting video · "+(nextHd?"HD":"SD")+"…":"Reconnecting ("+(attempt+2)+"/3)…");label.setVisibility(View.VISIBLE);
        if(!single)reportGridTiming(camera,"Retry "+(attempt+2)+" · "+(SystemClock.elapsedRealtime()-gridOpenedAt)+" ms since dashboard opened");
        ViewGroup container=layout.getParent() instanceof ViewGroup?(ViewGroup)layout.getParent():null;
        VLCVideoLayout fresh=new VLCVideoLayout(this);fresh.setFocusable(false);fresh.setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        if(container!=null){container.removeView(layout);container.addView(fresh,0,new FrameLayout.LayoutParams(-1,-1));}
        playback.postDelayed(()->{
            if(id==videoGeneration&&epoch==liveEpoch&&!shiftReplay&&!stopped&&unlockedScreen()){
                if(single){activeHd=nextHd;if(qualityButton!=null)qualityButton.setText(nextHd?"HD":"SD");}
                start(camera,nextHd,container==null?layout:fresh,label,attempt+1,audio);
            }
        },single?350L:500L);
    }
    void start(VivintClient.Camera camera,boolean hd,VLCVideoLayout layout,TextView label,int attempt,boolean audio){
        VivintClient.Stream stream=selectStream(camera,hd);
        String prefix="single".equals(screen)?camera.name+" · ":"";
        if(stream==null){label.setText(prefix+"Unavailable");label.setVisibility(View.VISIBLE);if("grid".equals(screen))reportGridTiming(camera,"No compatible stream");return;}
        final int id=videoGeneration;
        final boolean single="single".equals(screen);
        final long attemptStarted=SystemClock.elapsedRealtime();
        if(single){liveAttemptAt=attemptStarted;liveTimingReported=false;}else if("grid".equals(screen))reportGridTiming(camera,"Connecting · Attempt "+(attempt+1));
        Slot created=null;
        try{
            if(vlc==null){
                ArrayList<String> opts=new ArrayList<>();
                opts.add("--quiet");
                opts.add("--network-caching=1000");opts.add("--no-video-title-show");
                vlc=new LibVLC(this,opts);
            }
            Slot slot=new Slot(new MediaPlayer(vlc));created=slot;players.add(slot);
            slot.player.attachViews(layout,null,false,false);
            slot.player.setEventListener(event->{
                int type=event.type;
                int outputs=type==MediaPlayer.Event.Vout?event.getVoutCount():0;
                ui.post(()->{
                    if(id!=videoGeneration||slot.closed)return;
                    if(type==MediaPlayer.Event.Vout&&outputs>0){
                        slot.output=true;
                        if("single".equals(screen)&&!slot.frames)label.setText("Waiting for video…");
                        else if(!"single".equals(screen)&&!slot.frames)label.setText("Waiting for video…");
                    }
                    if(audio&&(type==MediaPlayer.Event.Playing||type==MediaPlayer.Event.Vout)){
                        playback.postDelayed(()->{
                            if(id!=videoGeneration||slot.closed)return;
                            try{
                                int tracks=slot.player.getAudioTracksCount();
                                if(tracks>0){
                                    slot.player.setVolume(100);
                                    int current=slot.player.getAudioTrack();
                                    MediaPlayer.TrackDescription[] available=slot.player.getAudioTracks();
                                    if(current<0&&available!=null)for(MediaPlayer.TrackDescription track:available)if(track.id>=0){slot.player.setAudioTrack(track.id);break;}
                                    slot.audioReady=slot.player.getAudioTrack()>=0;
                                    if(slot.frames)label.setText(slot.audioReady?"Live · Audio on":"Live · Audio track unavailable");
                                }else if(slot.frames)label.setText("Live · No audio track reported by camera");
                            }catch(RuntimeException e){if(slot.frames)label.setText("Live · Audio status unavailable");}
                        },2500);
                    }
                    if(type==MediaPlayer.Event.EncounteredError||type==MediaPlayer.Event.EndReached)
                        reconnect(camera,hd,layout,label,attempt,audio,id,slot);
                });
            });
            Media media=new Media(vlc,Uri.parse(stream.address));slot.media=media;
            {
                media.setHWDecoderEnabled(attempt<2,false);
                if(single||"grid".equals(screen))media.addOption(":network-caching="+(attempt==0?500:1000));
                media.addOption(":rtsp-tcp");media.addOption(":rtsp-user="+stream.username);
                media.addOption(":rtsp-pwd="+stream.password);
                if(!audio)media.addOption(":no-audio");
                else media.addOption(":audio");
                slot.player.setMedia(media);
            }
            slot.player.setVolume(audio?100:0);
            slot.player.play();
            if("single".equals(screen)){
                final long began=SystemClock.uptimeMillis();
                playback.postDelayed(new Runnable(){
                    long previous=-1;
                    long lastFrame=began;
                    // HD smoothness: 3 s after the first picture, at least 8 pictures/s and no freeze over 1 s.
                    long firstAt=0,firstCount=0,maxGap=0;boolean judged=!hd;
                    @Override public void run(){
                        if(id!=videoGeneration||slot.closed)return;
                        long displayed=displayedPictures(slot);
                        long now=SystemClock.uptimeMillis();
                        if(slot.frames&&!judged){
                            maxGap=Math.max(maxGap,now-lastFrame);
                            if(firstAt==0){firstAt=now;firstCount=Math.max(0,displayed);}
                            if(maxGap>1000||now-firstAt>=3000){
                                judged=true;
                                double fps=(Math.max(0,displayed)-firstCount)/Math.max(1.0,(now-firstAt)/1000.0);
                                if(maxGap>1000||fps<8){
                                    liveHistory(camera.name+" · HD too choppy ("+String.format(java.util.Locale.US,"%.1f",fps)+" pictures/s); HD hidden for this camera");
                                    markHdUnavailable(camera);
                                    showSingle(camera,false,audio,false);
                                    showNotice("HD is too choppy on this camera. Showing SD.");return;
                                }
                            }
                        }
                        if(displayed>0&&displayed!=previous){
                            lastFrame=now;
                            if(!slot.frames){slot.frames=true;liveConnected(camera,hd,attempt,true);}
                            label.setText("Live"+(audio?(slot.audioReady?" · Audio on":" · Audio requested"):" · Muted"));
                        }
                        previous=displayed;
                        if(displayed<0&&slot.output){
                            // Some LibVLC builds do not expose media statistics.
                            // Do not assume frames are displayed; retain manual quality recovery.
                            label.setText("Video connected"+(slot.audioReady?" · Audio on":""));
                            liveConnected(camera,hd,attempt,false);return;
                        }
                        // HD needs longer on cameras that send full pictures several seconds apart.
                        if(now-lastFrame>(slot.frames?12000:hd?12000:attempt==0?7000:12000)){
                            reconnect(camera,hd,layout,label,attempt,audio,id,slot);return;
                        }
                        playback.postDelayed(this,slot.frames&&judged?2000:250);
                    }
                },250);
            }else playback.postDelayed(new Runnable(){
                long previous=-1,lastFrame=SystemClock.uptimeMillis();
                public void run(){
                    if(id!=videoGeneration||slot.closed)return;
                    long count=displayedPictures(slot),now=SystemClock.uptimeMillis();
                    if(count>0&&count!=previous){
                        lastFrame=now;label.setVisibility(View.GONE);
                        if(!slot.frames){slot.frames=true;reportGridTiming(camera,"First frame observed · "+(SystemClock.elapsedRealtime()-attemptStarted)+" ms · Dashboard total "+(SystemClock.elapsedRealtime()-gridOpenedAt)+" ms · Attempt "+(attempt+1));}
                    }
                    previous=count;
                    if(count<0&&slot.output){
                        label.setVisibility(View.GONE);reportGridTiming(camera,"Video output ready (frame statistics unavailable) · "+(SystemClock.elapsedRealtime()-attemptStarted)+" ms");return;
                    }
                    if(now-lastFrame>(slot.frames?15000L:attempt==0?8000L:12000L)){reconnect(camera,hd,layout,label,attempt,audio,id,slot);return;}
                    playback.postDelayed(this,slot.frames?2000L:500L);
                }
            },500L);
        }catch(Exception|LinkageError e){
            if(created!=null){created.close();players.remove(created);}
            reconnect(camera,hd,layout,label,attempt,audio,id,null);
        }
    }
    long displayedPictures(Slot slot){
        try{
            Object stats=slot.media.getClass().getMethod("getStats").invoke(slot.media);
            if(stats==null)return 0;
            return ((Number)stats.getClass().getField("displayedPictures").get(stats)).longValue();
        }catch(Exception|LinkageError e){return -1;}
    }
    void releaseAll(){
        videoGeneration++;playback.removeCallbacksAndMessages(null);ui.removeCallbacks(hideControls);
        clipRequest++;thumbnailGeneration++;activeThumbnailRows.clear();liveEpoch++;
        cancelShiftSeek();shiftLoading=null;dvrEnabled=false;followDvrLive=false;dvrFailure="";dvrBufferingSince=0;shiftReplay=false;shiftUnavailable=false;shiftStartQueued=false;liveTimingReported=false;pendingShiftBehind=-1;
        if(shiftView!=null)shiftView.setPlayer(null);shiftView=null;
        if(shiftPlayer!=null){try{shiftPlayer.release();}catch(RuntimeException ignored){}shiftPlayer=null;}
        if(timeShift!=null){timeShift.close();timeShift=null;}
        liveVideoFrame=null;shiftControls=null;shiftTimeline=null;shiftStatus=null;shiftStartLabel=null;shiftEndLabel=null;eventTimeline=null;shiftPause=null;shiftLive=null;dvrButton=null;
        if(streamPlayer!=null){try{streamPlayer.release();}catch(RuntimeException ignored){}streamPlayer=null;}
        recordedEventMode=false;
        if(recordedVideo!=null){try{recordedVideo.stopPlayback();}catch(RuntimeException ignored){}recordedVideo=null;}
        recordedPlayer=null;
        if(privateEventClip!=null){privateEventClip.delete();privateEventClip=null;}
        qualityButton=null;singleCanvas=null;singleBar=null;singleHeading=null;activeCamera=null;activeAudio=false;controlsHidden=false;tileButtons.clear();
        for(Slot s:players)s.close();players.clear();
        if(vlc!=null){try{vlc.release();}catch(RuntimeException ignored){}vlc=null;}
    }
}
