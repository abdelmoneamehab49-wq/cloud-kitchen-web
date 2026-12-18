import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { PrismaClient, Role, OrderStatus } from '@prisma/client';
import { z } from 'zod';

const prisma = new PrismaClient();
const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, { cors: { origin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173' } });
const PORT = Number(process.env.PORT ?? 4000);
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET is required');
app.use(helmet());
app.use(cors({ origin: process.env.CLIENT_ORIGIN ?? 'http://localhost:5173' }));
app.use(express.json({ limit: '1mb' }));

type AuthRequest = express.Request & { user?: { id: string; role: Role } };
function auth(req: AuthRequest, res: express.Response, next: express.NextFunction) {
 const header = req.headers.authorization;
 if (!header?.startsWith('Bearer ')) return res.status(401).json({ error: 'Authentication required' });
 try { req.user = jwt.verify(header.slice(7), JWT_SECRET!) as { id: string; role: Role }; next(); }
 catch { return res.status(401).json({ error: 'Invalid or expired token' }); }
}
function allow(...roles: Role[]) { return (req: AuthRequest, res: express.Response, next: express.NextFunction) => {
 if (!req.user || !roles.includes(req.user.role)) return res.status(403).json({ error: 'Insufficient permissions' });
 next();
}; }
const asyncRoute = (fn: (req: AuthRequest, res: express.Response) => Promise<unknown>) =>
 (req: AuthRequest, res: express.Response, next: express.NextFunction) => { Promise.resolve(fn(req,res)).catch(next); };

app.get('/healthz', (_req,res) => res.json({ ok:true, service:'cloud-kitchen-api' }));
app.post('/api/auth/register', asyncRoute(async (req,res) => {
 const schema = z.object({ name:z.string().min(2), email:z.string().email(), password:z.string().min(8), role:z.enum(['CUSTOMER','KITCHEN_OWNER']).default('CUSTOMER') });
 const data = schema.parse(req.body);
 const passwordHash = await bcrypt.hash(data.password, 12);
 const user = await prisma.user.create({ data:{ name:data.name, email:data.email.toLowerCase(), passwordHash, role:data.role } });
 const token = jwt.sign({ id:user.id, role:user.role }, JWT_SECRET!, { expiresIn:'7d' });
 res.status(201).json({ token, user:{ id:user.id, name:user.name, email:user.email, role:user.role } });
}));
app.post('/api/auth/login', asyncRoute(async (req,res) => {
 const data = z.object({ email:z.string().email(), password:z.string().min(1) }).parse(req.body);
 const user = await prisma.user.findUnique({ where:{ email:data.email.toLowerCase() } });
 if (!user || !(await bcrypt.compare(data.password,user.passwordHash))) return res.status(401).json({ error:'Invalid email or password' });
 const token = jwt.sign({ id:user.id, role:user.role }, JWT_SECRET!, { expiresIn:'7d' });
 res.json({ token, user:{ id:user.id, name:user.name, email:user.email, role:user.role } });
}));
app.get('/api/kitchens', asyncRoute(async (_req,res) => {
 const kitchens = await prisma.kitchen.findMany({ where:{ isApproved:true, isOpen:true }, include:{ products:{ where:{ isAvailable:true } } } });
 res.json(kitchens);
}));
app.post('/api/kitchens', auth, allow(Role.KITCHEN_OWNER), asyncRoute(async (req,res) => {
 const data = z.object({ name:z.string().min(2), description:z.string().optional() }).parse(req.body);
 const kitchen = await prisma.kitchen.create({ data:{ ...data, ownerId:req.user!.id } });
 res.status(201).json(kitchen);
}));
app.post('/api/kitchens/:kitchenId/products', auth, allow(Role.KITCHEN_OWNER), asyncRoute(async (req,res) => {
 const kitchen = await prisma.kitchen.findFirst({ where:{ id:req.params.kitchenId, ownerId:req.user!.id } });
 if (!kitchen) return res.status(404).json({ error:'Kitchen not found' });
 const data = z.object({ name:z.string().min(2), description:z.string().optional(), price:z.number().int().positive(), categoryId:z.string().optional() }).parse(req.body);
 res.status(201).json(await prisma.product.create({ data:{ ...data, kitchenId:kitchen.id } }));
}));
app.post('/api/orders', auth, allow(Role.CUSTOMER), asyncRoute(async (req,res) => {
 const data = z.object({ kitchenId:z.string(), deliveryAddress:z.string().min(5), notes:z.string().optional(), items:z.array(z.object({ productId:z.string(), quantity:z.number().int().min(1).max(50) })).min(1) }).parse(req.body);
 const products = await prisma.product.findMany({ where:{ id:{ in:data.items.map(i=>i.productId) }, kitchenId:data.kitchenId, isAvailable:true } });
 if (products.length !== new Set(data.items.map(i=>i.productId)).size) return res.status(400).json({ error:'One or more products are unavailable' });
 const subtotal = data.items.reduce((sum,item)=>sum+(products.find(p=>p.id===item.productId)!.price*item.quantity),0);
 const order = await prisma.order.create({ data:{ orderNumber:`CK-${Date.now()}`, customerId:req.user!.id, kitchenId:data.kitchenId, subtotal, total:subtotal, deliveryAddress:data.deliveryAddress, notes:data.notes, items:{ create:data.items.map(item=>({ productId:item.productId, quantity:item.quantity, unitPrice:products.find(p=>p.id===item.productId)!.price })) } }, include:{ items:true } });
 io.to(`kitchen:${data.kitchenId}`).emit('order:new', order);
 res.status(201).json(order);
}));
app.get('/api/orders/mine', auth, allow(Role.CUSTOMER), asyncRoute(async (req,res) => {
 res.json(await prisma.order.findMany({ where:{ customerId:req.user!.id }, include:{ items:{ include:{ product:true } }, kitchen:true }, orderBy:{ createdAt:'desc' } }));
}));
app.get('/api/kitchen/orders', auth, allow(Role.KITCHEN_OWNER), asyncRoute(async (req,res) => {
 const kitchen = await prisma.kitchen.findUnique({ where:{ ownerId:req.user!.id } });
 if (!kitchen) return res.status(404).json({ error:'Create a kitchen profile first' });
 res.json(await prisma.order.findMany({ where:{ kitchenId:kitchen.id }, include:{ items:{ include:{ product:true } }, customer:{ select:{ name:true, phone:true } } }, orderBy:{ createdAt:'desc' } }));
}));
app.patch('/api/orders/:id/status', auth, allow(Role.KITCHEN_OWNER,Role.ADMIN), asyncRoute(async (req,res) => {
 const status = z.nativeEnum(OrderStatus).parse(req.body.status);
 const order = await prisma.order.findUnique({ where:{ id:req.params.id }, include:{ kitchen:true } });
 if (!order) return res.status(404).json({ error:'Order not found' });
 if (req.user!.role===Role.KITCHEN_OWNER && order.kitchen.ownerId!==req.user!.id) return res.status(403).json({ error:'This order belongs to another kitchen' });
 const updated = await prisma.order.update({ where:{ id:order.id }, data:{ status } });
 io.emit(`order:${order.id}:status`, { orderId:order.id, status });
 res.json(updated);
}));
app.get('/api/admin/overview', auth, allow(Role.ADMIN), asyncRoute(async (_req,res) => {
 const [users,kitchens,orders] = await Promise.all([prisma.user.count(),prisma.kitchen.count(),prisma.order.count()]);
 res.json({ users,kitchens,orders });
}));
io.on('connection', socket => {
 socket.on('kitchen:join', (kitchenId:string) => socket.join(`kitchen:${kitchenId}`));
});
app.use((err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction) => {
 if (err instanceof z.ZodError) return res.status(400).json({ error:'Invalid request', details:err.flatten() });
 console.error(err); return res.status(500).json({ error:'Internal server error' });
});
httpServer.listen(PORT, () => console.log(`Cloud Kitchen API listening on ${PORT}`));
