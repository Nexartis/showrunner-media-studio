// SPDX-License-Identifier: MIT
// Studio ident. Analytic luminous ribbons, with perspective, focal falloff and additive light.
#include <algorithm>
#include <vector>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <random>
using namespace std;
constexpr int W=1600,H=900;
struct C {float r,g,b; C operator+(C a)const{return {r+a.r,g+a.g,b+a.b};} C operator*(float a)const{return {r*a,g*a,b*a};}};
vector<C> p(W*H),a(W*H),b(W*H);
vector<unsigned char> out(W*H*3);
float sq(float n){return n*n;}
float g(float n){return expf(-n*n);}
float clamp01(float x){return min(1.f,max(0.f,x));}
C mix(C x,C y,float f){return x*(1-f)+y*f;}
void dot(float x,float y,C c){
 int i=int(x),j=int(y);if(i<0||j<0||i>=W-1||j>=H-1)return;
 float u=x-i,v=y-j;int k=j*W+i;
 p[k]=p[k]+c*((1-u)*(1-v));p[k+1]=p[k+1]+c*(u*(1-v));
 p[k+W]=p[k+W]+c*((1-u)*v);p[k+W+1]=p[k+W+1]+c*(u*v);
}
C hue(float k){
 C colors[]={{.1,.05,1},{.028,.24,1},{.04,.86,1},{.29,.08,1},{.68,.09,1},{1,.085,.35},{1,.19,.035},{1,.65,.2}};
 k=clamp01(k)*6.9999f;int i=int(k);return mix(colors[i],colors[i+1],k-i);
}
void blur(vector<C>&src,vector<C>&dst,int r,bool horiz){
 int n=horiz?W:H,m=horiz?H:W,step=horiz?1:W;
 for(int i=0;i<m;i++){
 int z=horiz?i*W:i;C s={0,0,0};
 for(int x=-r;x<n;x++){
  if(x+r<n)s=s+src[z+(x+r)*step];
  if(x-r-1>=0)s=s+src[z+(x-r-1)*step]*(-1);
  if(x>=0)dst[z+x*step]=s*(1.f/(2*r+1));
 }}}
void bloom(int r,float v){blur(p,a,r,true);blur(a,b,r,false);blur(b,a,r,true);blur(a,b,r,false);for(int i=0;i<W*H;i++)p[i]=p[i]+b[i]*v;}
void frame(int f){
 fill(p.begin(),p.end(),C{0,0,0}); float t=2*M_PI*f/288;
 mt19937 gen(24027);auto rng=[&](){return float(gen())/4294967296.f;};
 for(int layer=0;layer<3;layer++)for(int i=0;i<(layer?102:186);i++){
 float v=float(i)/(layer?101:185),d=v*2-1, phase=layer*1.45f;
 float brightness=1.62f*(.037f+.059f*sq(sinf(i*.46f)))*(.38f+1.55f*pow(rng(),3.f));
 if(i%33==1||!i)brightness*=4;
 float q=0;
 for(int x=0;x<W*2;x++){
 float u=x/(W*2.f),w=u-.635f;
 float curve=(.25f*sinf(8.7f*w+.18f*sinf(t)+phase)+.13f*sinf(14*w+.6f*cosf(t)+v*.95f+phase))*(.32f+.72f*g((w-.06f)*3.2f));
 float angle=(w*7.6f+.74f*cosf(t+phase)+.32f*sinf(t)+phase+.95f*d);
 float depth=sinf(angle)*d;
 float sweep=cosf(angle)*d*(.295f+.028f*sinf(t+u*7))+.037f*sinf(17*w+3*d+phase+t);
 float y=H*(.51f-curve+sweep+layer*.11f+.09f*sinf(8*w+phase+t)*depth);
 C col=hue(u*1.34f-.27f+v*.135f+.047f*sinf(t+phase+u*6)+.036f*sinf(4*angle));
 float lum=brightness*(.12f+.88f*g((u-.69f)*2.94f))*(.31f+.8f*sq(sinf(13*w+v*.8f-.5f*t+phase))+.21f*depth);
 if(layer)lum*=.29f;
 if(x)lum*=sqrtf(1+sq(y-q)*4);
 q=y;
 dot(x*.5f,y,col*lum);
 if(rng()<.016f)dot(x*.5f,y+(rng()-.5f)*58,col*lum*5);
 }}
 for(int i=0;i<4600;i++){
 float x=rng()*W,y=rng()*H;float dr=rng()*23,t1=t+5*rng();
 x+=dr*cosf(t1);y+=dr*sinf(t1);
 float power=(.04f+.87f*powf(rng(),5))*(.17f+.82f*sq(cosf(t1*2)))*g((x/W-.72f)*3.f);
 C c=hue(x/W+.08f*sinf(y))*power;
 dot(x,y,c);if(i%50==0){dot(x,y,c*15);for(int j=-8;j<=8;j++){dot(x+j,y,c*g(j*.5f));dot(x,y+j,c*g(j*.47f));}}
 }
 bloom(3,.72);bloom(13,.69);bloom(45,.56);
 for(int y=0,i=0;y<H;y++)for(int x=0;x<W;x++,i++){
 float u=x/float(W),v=y/float(H);
 C c=p[i]+C{.017,.015,.055}*g(2.2f*(v-.49f))*g(2.5f*(u-.7f))+C{.025,.002,.017}*g(3*(u-.86f))*g(2*(v-.55f));
 float grain=(rng()-.5f)*3.7f;
 auto cv=[&](float k){return (unsigned char)max(0.f,min(255.f,255.f*(1.f-expf(-1.83f*powf(max(0.f,k),.79f)))+grain));};
 out[3*i]=cv(c.r+.0038f);out[3*i+1]=cv(c.g+.0041f);out[3*i+2]=cv(c.b+.0091f);
 }
 fwrite(out.data(),1,out.size(),stdout);
}
int main(int n,char**argv){int index=n>1?atoi(argv[1]):0;int count=n>2?atoi(argv[2]):1;for(int i=index;i<index+count;i++)frame(i);}
