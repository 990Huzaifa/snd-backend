import {
    Column,
    CreateDateColumn,
    Entity,
    JoinColumn,
    ManyToOne,
    OneToMany,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';
import { Company } from './company.entity';
import { PurchaseStockItem } from './purchase-stock.entity';
import { OpeningStockItem } from './opening-stock.entity';
import { StockBalance, StockMovement } from './stock.entity';
import { StockTransferItem } from './stock-transfer.entity';
import { SchemeProduct, SchemeProductCategory } from './scheme.entity';
import { SaleReturnItem } from './sale-return.entity';

@Entity('product_categories')
export class ProductCategory {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    name: string;

    @Column()
    slug: string;

    @Column({ name: 'created_by', nullable: true })
    createdBy: string;

    @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'created_by' })
    createdByUser: User | null;

    @OneToMany(() => Product, (product) => product.category)
    products: Product[];

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;

    @OneToMany(() => SchemeProductCategory, (schemeProductCategory) => schemeProductCategory.productCategory, { onDelete: 'CASCADE' })
    schemeProductCategories: SchemeProductCategory[];
}

@Entity('flavours')
export class Flavour {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    name: string;

    @Column({nullable: true})
    sku: string;

    @OneToMany(() => ProductFlavour, (productFlavour) => productFlavour.flavour)
    products: ProductFlavour[];

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;

}

@Entity({ name: 'uoms' })
export class Uom {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    name: string;

    @Column({ type: 'uuid', nullable: true })
    childUomId: string | null;

    @ManyToOne(() => Uom, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'childUomId' })
    childUom: Uom | null;

    @Column({ name: 'is_base', default: false })
    isBase: boolean;

    @OneToMany(() => ProductPricing, (productPricing) => productPricing.uom)
    pricings: ProductPricing[];

    @OneToMany(() => StockBalance, (stockBalance) => stockBalance.uom)
    stockBalances: StockBalance[];

    @OneToMany(() => StockMovement, (stockMovement) => stockMovement.uom)
    stockMovements: StockMovement[];
}

@Entity('product_brands')
export class ProductBrand {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    name: string;

    @OneToMany(() => Product, (product) => product.brand)
    products: Product[];

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}

@Entity('products')
export class Product {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    categoryId: string;

    @ManyToOne(() => ProductCategory, (category) => category.products, { onDelete: 'RESTRICT' })
    @JoinColumn()
    category: ProductCategory;

    @Column({ nullable: true })
    companyId: string | null;

    @ManyToOne(() => Company, (company) => company.products, {
        nullable: true,
        onDelete: 'RESTRICT',
    })
    @JoinColumn({ name: 'companyId' })
    company: Company | null;

    @Column({unique: true })
    skuCode: string;

    @Column()
    name: string;

    @Column({nullable: true })
    hsCode: string;

    @Column({nullable: true })
    description: string;

    @Column({nullable: true })
    brandId: string;

    @ManyToOne(() => ProductBrand, (brand) => brand.products, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'brandId' })
    brand: ProductBrand | null;

    @Column({nullable: true })
    image: string | null;

    @Column({ default: true })
    isActive: boolean;

    @ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn({ name: 'createdBy' })
    createdBy: User | null;

    @Column({ default: false })
    isDelete: boolean;

    @OneToMany(() => ProductFlavour, (flavour) => flavour.product)
    flavours: ProductFlavour[];

    @OneToMany(() => ProductPricing, (pricing) => pricing.product)
    pricing: ProductPricing[];

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;


    @OneToMany(() => PurchaseStockItem, (purchaseStockItem) => purchaseStockItem.product)
    purchaseStockItems: PurchaseStockItem[];

    @OneToMany(() => OpeningStockItem, (openingStockItem) => openingStockItem.product)
    openingStockItems: OpeningStockItem[];

    @OneToMany(() => StockMovement, (stockMovement) => stockMovement.product)
    stockMovements: StockMovement[];

    @OneToMany(() => StockBalance, (stockBalance) => stockBalance.product)
    stockBalances: StockBalance[];

    @OneToMany(() => StockTransferItem, (stockTransferItem) => stockTransferItem.product)
    stockTransferItems: StockTransferItem[];

    @OneToMany(() => ProductPricingJob, (productPricingJob) => productPricingJob.product)
    pricingJobs: ProductPricingJob[];

    @OneToMany(() => SchemeProduct, (schemeProduct) => schemeProduct.product, { onDelete: 'CASCADE' })
    schemes: SchemeProduct[];

    @OneToMany(() => SaleReturnItem, (saleReturnItem) => saleReturnItem.product)
    saleReturnItems: SaleReturnItem[];
}

@Entity('product_flavours')
export class ProductFlavour {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Product, (product) => product.flavours, { onDelete: 'CASCADE' })
    @JoinColumn()
    product: Product;

    @Column()
    productId: string;

    @ManyToOne(() => Flavour, (flavour) => flavour.products, { onDelete: 'RESTRICT' })
    @JoinColumn({ name: 'flavourId' })
    flavour: Flavour;

    @Column()
    flavourId: string;

    @Column({ nullable: true })
    productFlavourSku: string;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;

    @OneToMany(() => OpeningStockItem, (openingStockItem) => openingStockItem.productFlavour)
    openingStockItems: OpeningStockItem[];
    @OneToMany(() => StockMovement, (stockMovement) => stockMovement.productFlavour)
    stockMovements: StockMovement[];
    @OneToMany(() => StockBalance, (stockBalance) => stockBalance.productFlavour)
    stockBalances: StockBalance[];
    @OneToMany(() => StockTransferItem, (stockTransferItem) => stockTransferItem.productFlavour)
    stockTransferItems: StockTransferItem[];
}

@Entity('product_pricings')
export class ProductPricing {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    productId: string;

    @ManyToOne(() => Product, (product) => product.pricing, { onDelete: 'CASCADE' })
    @JoinColumn()
    product: Product;

    @Column()
    uomId: string;

    @ManyToOne(() => Uom, (uom) => uom.pricings, { onDelete: 'RESTRICT' })
    @JoinColumn()
    uom: Uom;

    @Column()
    tradePrice: string;

    @Column()
    retailPrice: string;

    @Column()
    quantity: number;

    @Column({ default: 0, type: 'decimal', precision: 10, scale: 2 })
    gst: string;

    @Column({ default: 0, type: 'decimal', precision: 10, scale: 2 })
    offer: string;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;

    @OneToMany(() => OpeningStockItem, (openingStockItem) => openingStockItem.productPricing)
    openingStockItems: OpeningStockItem[];

    @OneToMany(() => StockTransferItem, (stockTransferItem) => stockTransferItem.productPricing)
    stockTransferItems: StockTransferItem[];
    @OneToMany(() => ProductPricingJob, (productPricingJob) => productPricingJob.productPricing)
    pricingJobs: ProductPricingJob[];

    @OneToMany(() => SchemeProduct, (schemeProduct) => schemeProduct.productPricing, { onDelete: 'CASCADE' })
    schemeProducts: SchemeProduct[];

}

@Entity('product_pricing_jobs')
export class ProductPricingJob {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column()
    productId: string;

    @ManyToOne(() => Product, (product) => product.pricingJobs, { onDelete: 'CASCADE' })
    @JoinColumn()
    product: Product;
    
    @Column()
    productPricingId: string;

    @ManyToOne(() => ProductPricing, (productPricing) => productPricing.pricingJobs, { onDelete: 'CASCADE' })
    @JoinColumn()
    productPricing: ProductPricing;

    @Column()
    startDate: Date;

    @Column()
    status: 'PENDING' | 'COMPLETED' | 'FAILED';

    @Column()
    tradePrice: string;

    @Column()
    retailPrice: string;

    @Column()
    quantity: number;

    @Column({ default: 0, type: 'decimal', precision: 10, scale: 2 })
    gst: string;

    @Column({ default: 0, type: 'decimal', precision: 10, scale: 2 })
    offer: string;

    @Column()
    errorMessage: string;

    @CreateDateColumn()
    createdAt: Date;

    @UpdateDateColumn()
    updatedAt: Date;
}
